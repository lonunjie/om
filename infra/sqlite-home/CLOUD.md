# A Beacon on a Google Cloud VM

**It is not free.** Google's free tier covers the small VM and its disk, but not the public IPv4 address the Beacon needs: about **US$0.005 an hour, roughly US$3.60 a month**. You also need a billing account (Google asks for a payment card to start). If you want a Beacon that costs nothing, use OM's Cloudflare setup instead.

Checked on 2027-01-02 against Google's [free tier](https://docs.cloud.google.com/free/docs/free-cloud-features) and [network pricing](https://cloud.google.com/vpc/network-pricing); check them again before you start.

| What | Free tier |
|---|---|
| VM | one `e2-micro` a month, only in `us-west1`, `us-central1` or `us-east1` |
| Disk | 30 GB **standard** persistent disk (other disk types are billed) |
| Traffic out | 1 GB a month from North America (not to China or Australia); more is billed |
| Public IPv4 | about one hour a month; the rest is billed |

Set a [budget alert](https://docs.cloud.google.com/billing/docs/how-to/budgets) before anything else. It warns you; it does not stop the spending.

**Not tried on a real Google Cloud project** (its logic is tested against a stand-in for `gcloud`).

1. Open [Cloud Shell](https://shell.cloud.google.com) and pick your project. Have your domain name and the setup value OM shows.
2. Run the guided setup. It shows the cost, asks before creating anything, waits while you point your name at the new address, installs the Beacon and checks it. If it stops, run the same command again.

```sh
curl -fsSLO https://raw.githubusercontent.com/lonunjie/om/main/infra/sqlite-home/gcp.sh
bash gcp.sh --domain beacon.example.org --setup-value <value OM shows>
```

To stop paying, remove the VM, the address and the firewall rule (an address left unused costs more than one in use).

```sh
bash gcp.sh --delete
```
