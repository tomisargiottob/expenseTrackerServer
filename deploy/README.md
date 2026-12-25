# Deploy

Everything runs on one EC2 server (Amazon Linux 2023), behind nginx:

| Address | Repository | Branch that deploys | On the server |
| --- | --- | --- | --- |
| `app.facturama.com.ar/api` | `expenseTrackerServer` | `main` | `~/backend/current`, PM2 app `facturama-api`, port 5000 |
| `app.facturama.com.ar` | `invoicer` | `master` | `/var/www/html` |
| `facturama.com.ar` | `facturama-landing` | `main` | `/var/www/landing` |

Each repository has its workflow in `.github/workflows/deploy.yml`. It also runs on pull requests, without deploying.

## GitHub settings

- `DEPLOY_SSH_KEY`, a secret in the three repositories: private key of the deploy user.
- `VITE_ARCA_DELEGATE_CUIT`, a variable (not a secret) in `invoicer`: the CUIT customers delegate to in ARCA.

## Backend

`release.sh` runs on the server. It checks the variables, runs the migrations, swaps the version and waits for it to answer. If it does not, it starts the previous one again. Migrations are not undone.

- **Variables:** in `~/backend/shared/.env`, only on the server. After a change, run `release.sh` again with the live release.
- **Go back:** `ls -t ~/backend/releases`, then `bash ~/backend/releases/<id>/deploy/release.sh <id>`.
- **Logs:** `pm2 logs facturama-api`.
- The swap takes a few seconds, during which the API does not answer.

## First time on the server

```bash
mkdir -p ~/backend/releases ~/backend/shared
cp -p ~/backend/expenseTrackerServer/.env ~/backend/shared/.env && chmod 600 ~/backend/shared/.env
ln -sfn ~/backend/expenseTrackerServer ~/backend/current   # what a failed first deploy goes back to
```

Then add to `~/backend/shared/.env` the variables that `release.sh` reports as missing. The landing's steps are in its README.
