// SPDX-License-Identifier: MPL-2.0
package org.lonunjie.om;

import android.net.Uri;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.DataInputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;

import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * The little of RFC 6455 one wake socket needs, on the platform's TLS (the platform has no WebSocket client and the app adds
 * no library). It sends the page's authentication frame unread, keeps the socket alive with the channel's text ping, and
 * reads each event's sequence number. It reconnects with a growing pause and gives up only when the Home says the
 * capability is no longer good.
 */
final class WakeSocket implements Runnable {
  interface Listener {
    void stored(String label, long head, boolean ready);
  }

  private static final int PING_MS = 4 * 60_000;
  private static final int CONNECT_MS = 15_000;
  private static final long MAX_PAUSE_MS = 5 * 60_000;
  private static final int UNAUTHORIZED = 4401;
  private static final int TEXT = 1;
  private static final int BINARY = 2;
  private static final int CLOSE = 8;
  private static final int PING = 9;
  private static final int PONG = 10;

  private final Uri url;
  private final String protocols;
  private final String label;
  private final byte[] auth;
  private final Listener listener;
  private final SecureRandom random = new SecureRandom();
  private final Thread thread = new Thread(this, "om-wake");
  private volatile boolean closed;
  private volatile Socket socket;

  private WakeSocket(Uri url, String protocols, String label, byte[] auth, Listener listener) {
    this.url = url;
    this.protocols = protocols;
    this.label = label;
    this.auth = auth;
    this.listener = listener;
  }

  /** Starts one socket, or null for a description this host will not use: only {@code wss:} is dialled. */
  static WakeSocket open(JSONObject description, Listener listener) {
    Uri url = Uri.parse(description.optString("url"));
    JSONArray protocols = description.optJSONArray("protocols");
    byte[] auth = Base64.decode(description.optString("auth"), Base64.DEFAULT);
    if (!"wss".equals(url.getScheme()) || url.getHost() == null || protocols == null || protocols.length() != 2 || auth.length == 0 || auth.length > 125) return null;
    String first = protocols.optString(0);
    String label = protocols.optString(1);
    if (!first.matches("[a-z0-9.]+") || !label.matches("om\\.q\\.[0-9a-f]{32}")) return null;
    WakeSocket s = new WakeSocket(url, first + ", " + label, label, auth, listener);
    s.thread.start();
    return s;
  }

  void close() {
    closed = true;
    thread.interrupt();
    // Closing a TLS socket can write, which the UI thread may not do.
    Socket open = socket;
    if (open != null) new Thread(() -> drop(open)).start();
  }

  private static void drop(Socket open) {
    try {
      open.close();
    } catch (IOException ignored) {
      // Already gone.
    }
  }

  @Override
  public void run() {
    long pause = 5000;
    while (!closed) {
      try {
        if (!session()) return;
        pause = 5000;
      } catch (IOException | RuntimeException e) {
        // Retried below.
      }
      try {
        Thread.sleep(pause + random.nextInt(2000));
      } catch (InterruptedException e) {
        return;
      }
      pause = Math.min(pause * 2, MAX_PAUSE_MS);
    }
  }

  /** One connection, until it fails. False when there is no point trying again. */
  private boolean session() throws IOException {
    int port = url.getPort() < 0 ? 443 : url.getPort();
    Socket plain = new Socket();
    plain.connect(new InetSocketAddress(url.getHost(), port), CONNECT_MS);
    try (SSLSocket tls = (SSLSocket) ((SSLSocketFactory) SSLSocketFactory.getDefault()).createSocket(plain, url.getHost(), port, true)) {
      socket = tls;
      if (closed) return false;
      SSLParameters parameters = tls.getSSLParameters();
      parameters.setEndpointIdentificationAlgorithm("HTTPS");
      tls.setSSLParameters(parameters);
      tls.setSoTimeout(CONNECT_MS);
      tls.startHandshake();
      DataInputStream in = new DataInputStream(new BufferedInputStream(tls.getInputStream()));
      OutputStream out = tls.getOutputStream();
      upgrade(in, out, port);
      send(out, BINARY, auth);
      boolean ready = false;
      boolean waiting = false;
      while (!closed) {
        int first;
        try {
          first = in.read();
        } catch (SocketTimeoutException e) {
          if (!ready || waiting) throw e;
          send(out, TEXT, "ping".getBytes(StandardCharsets.US_ASCII));
          waiting = true;
          tls.setSoTimeout(CONNECT_MS);
          continue;
        }
        if (first < 0) throw new EOFException();
        tls.setSoTimeout(CONNECT_MS);
        int opcode = first & 0x0f;
        int length = in.readUnsignedByte();
        if (length == 126) length = in.readUnsignedShort();
        // Frames on this channel are at most 256 bytes and a server never masks.
        if (length > 256) throw new IOException("bad frame");
        byte[] payload = new byte[length];
        in.readFully(payload);
        if (opcode == CLOSE) {
          return length < 2 || (((payload[0] & 0xff) << 8) | (payload[1] & 0xff)) != UNAUTHORIZED;
        }
        if (opcode == PING) send(out, PONG, payload);
        if (opcode == BINARY) {
          long head = sequence(payload);
          if (head >= 0) listener.stored(label, head, !ready);
          ready = true;
        }
        waiting = false;
        tls.setSoTimeout(PING_MS);
      }
      return false;
    } finally {
      socket = null;
    }
  }

  private void upgrade(DataInputStream in, OutputStream out, int port) throws IOException {
    byte[] nonce = new byte[16];
    random.nextBytes(nonce);
    String request = "GET " + url.getEncodedPath() + " HTTP/1.1\r\n"
        + "Host: " + url.getHost() + (port == 443 ? "" : ":" + port) + "\r\n"
        + "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n"
        + "Sec-WebSocket-Key: " + Base64.encodeToString(nonce, Base64.NO_WRAP) + "\r\n"
        + "Sec-WebSocket-Protocol: " + protocols + "\r\n\r\n";
    out.write(request.getBytes(StandardCharsets.US_ASCII));
    out.flush();
    StringBuilder head = new StringBuilder();
    while (head.indexOf("\r\n\r\n") < 0) {
      int c = in.read();
      if (c < 0 || head.length() > 8192) throw new IOException("no upgrade");
      head.append((char) c);
    }
    if (!head.toString().startsWith("HTTP/1.1 101")) throw new IOException("no upgrade");
  }

  /** One masked, unfragmented client frame of at most 125 bytes. */
  private void send(OutputStream out, int opcode, byte[] payload) throws IOException {
    byte[] mask = new byte[4];
    random.nextBytes(mask);
    int length = Math.min(payload.length, 125);
    byte[] frame = new byte[6 + length];
    frame[0] = (byte) (0x80 | opcode);
    frame[1] = (byte) (0x80 | length);
    System.arraycopy(mask, 0, frame, 2, 4);
    for (int i = 0; i < length; i++) frame[6 + i] = (byte) (payload[i] ^ mask[i % 4]);
    out.write(frame);
    out.flush();
  }

  /** The sequence of a WakeEvent, the CBOR map {0: major, 1: kind, 2: seq} of unsigned integers; -1 for anything else. */
  private static long sequence(byte[] event) {
    int at = 1;
    long value = -1;
    if (event.length < 1 || event[0] != (byte) 0xa3) return -1;
    for (int field = 0; field < 3; field++) {
      at++; // the key, a one-byte integer
      if (at >= event.length) return -1;
      int head = event[at++] & 0xff;
      if (head < 24) {
        value = head;
        continue;
      }
      if (head > 27) return -1;
      int size = 1 << (head - 24);
      if (at + size > event.length) return -1;
      value = 0;
      for (int i = 0; i < size; i++) value = (value << 8) | (event[at++] & 0xff);
    }
    return at == event.length ? value : -1;
  }
}
