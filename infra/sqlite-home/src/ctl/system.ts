// SPDX-License-Identifier: AGPL-3.0-or-later
// The files a Beacon install writes on Debian and Ubuntu: service units, web-server block and OS security updates.

export const MARKER = "# managed by om-beacon";

export const envFile = (admission: string, port: number, domain: string, source: string): string => `${MARKER}
# OM_ADMISSION is the setup value OM shows when you add your own Beacon. It is a hash, not a secret.
OM_ADMISSION=${admission}
OM_HOST=127.0.0.1
OM_PORT=${String(port)}
OM_BEACON_DOMAIN=${domain}
# Where signed updates come from. Whatever serves them, only releases signed by OM's release keys install.
OM_BEACON_SOURCE=${source}
`;

export const serviceUnit = `${MARKER}
[Unit]
Description=OM Beacon
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=300
StartLimitBurst=20

[Service]
Type=simple
DynamicUser=yes
StateDirectory=om-beacon
StateDirectoryMode=0700
UMask=0077
EnvironmentFile=/etc/om-beacon/beacon.env
Environment=OM_DATA_DIR=/var/lib/om-beacon
ExecStart=/opt/om-beacon/current/node /opt/om-beacon/current/beacon.mjs
TimeoutStopSec=20
Restart=always
RestartSec=2
# The Beacon talks only to the HTTPS proxy on this machine; it may not reach anything else.
IPAddressDeny=any
IPAddressAllow=localhost
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
ProtectProc=invisible
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
CapabilityBoundingSet=
AmbientCapabilities=
SystemCallFilter=@system-service
SystemCallArchitectures=native
MemoryMax=1G
TasksMax=64
LimitNOFILE=4096

[Install]
WantedBy=multi-user.target
`;

const job = (description: string, command: string): string => `${MARKER}
[Unit]
Description=${description}
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/bin/om-beacon ${command}
PrivateTmp=yes
ProtectHome=yes
`;

const timer = (description: string, spread: string): string => `${MARKER}
[Unit]
Description=${description}

[Timer]
OnCalendar=daily
RandomizedDelaySec=${spread}
Persistent=true

[Install]
WantedBy=timers.target
`;

export const units: Record<string, string> = {
  "om-beacon.service": serviceUnit,
  "om-beacon-update.service": job("Install a signed OM Beacon update", "update --auto"),
  "om-beacon-update.timer": timer("Daily check for an OM Beacon update", "6h"),
  "om-beacon-backup.service": job("Back up the OM Beacon", "backup"),
  "om-beacon-backup.timer": timer("Daily OM Beacon backup", "2h"),
};

/** Caddy keeps no access log unless one is configured; none is. */
export const caddyfile = (domain: string, port: number): string => `${MARKER}
${domain} {
	reverse_proxy 127.0.0.1:${String(port)}
}
`;

/** True when a Caddyfile is ours or the untouched package default, so writing over it loses nothing. */
export const replaceableCaddyfile = (text: string): boolean => {
  const meaning = text.split("\n").map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#")).join(" ");
  return text.startsWith(MARKER) || meaning === "" || meaning === ":80 { root * /usr/share/caddy file_server }";
};

export const aptPeriodic = `${MARKER}
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
`;

export const aptReboot = `${MARKER}
// Security updates that need a restart (kernel, system libraries) take effect without anyone having to remember.
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:00";
`;
