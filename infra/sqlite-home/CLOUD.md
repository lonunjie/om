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

These commands have **not been tried on a real Google Cloud project**.

1. Open [Cloud Shell](https://shell.cloud.google.com), pick your project, and create the VM with a fixed address and the web ports open.

```sh
gcloud services enable compute.googleapis.com
gcloud compute addresses create om-beacon --region=us-central1
gcloud compute instances create om-beacon --zone=us-central1-a --machine-type=e2-micro \
  --image-family=debian-12 --image-project=debian-cloud --boot-disk-size=30GB --boot-disk-type=pd-standard \
  --address=om-beacon --tags=om-beacon
gcloud compute firewall-rules create om-beacon-web --allow=tcp:80,tcp:443 --target-tags=om-beacon
gcloud compute addresses describe om-beacon --region=us-central1 --format='value(address)'
```

2. Point your domain name at the address the last command printed.
3. Sign in to the VM and install, as in [the README](README.md#install-on-a-debian-or-ubuntu-server-recommended).

```sh
gcloud compute ssh om-beacon --zone=us-central1-a
```

To stop paying, delete both the VM and the address (an address left unused costs more than one in use).

```sh
gcloud compute instances delete om-beacon --zone=us-central1-a
gcloud compute addresses delete om-beacon --region=us-central1
```
