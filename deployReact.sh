#!/bin/bash
# Builds the site and puts it live. The new version is installed beside the running one and swapped in
# at the end; if it doesn't answer, the old one goes back.
#
# ./deployReact.sh -k ~/Documents/keys/production.pem -h juliascope.com -s juliascope
#
# Needs service/dbConfig.json (not in git): dbUsername, dbPassword, dbHostname, geminiKey, adminPassword.
# To undo a deploy later: on the server, swap services/<service> with services/<service>.previous and
# run pm2 restart <service>. Logs: pm2 logs <service>
set -euo pipefail
cd "$(dirname "$0")"

port=3000
while getopts k:h:s:p: flag; do
    case "$flag" in
        k) key=$OPTARG;;
        h) hostname=$OPTARG;;
        s) service=$OPTARG;;
        p) port=$OPTARG;;
        *) exit 1;;
    esac
done
if [[ -z "${key:-}" || -z "${hostname:-}" || -z "${service:-}" ]]; then
    printf "\nMissing required parameter.\n"
    printf "  syntax: deployReact.sh -k <pem key file> -h <hostname> -s <service> [-p <port the service listens on>]\n\n"
    exit 1
fi
if ! node -e 'process.exit(require("./service/dbConfig.json").adminPassword ? 0 : 1)'; then
    printf "\nservice/dbConfig.json is missing or has no adminPassword.\n\n"
    exit 1
fi
remote() { ssh -i "$key" "ubuntu@$hostname" bash -s -- "$service" "$port"; }

printf "\n----> Building\n"
npm ci
npm run build
rm -rf build
mkdir build
trap 'rm -rf build' EXIT
cp -r dist build/public
cp service/{index.js,app.js,package.json,package-lock.json,dbConfig.json} build
chmod 600 build/dbConfig.json

printf "\n----> Copying to %s\n" "$hostname"
remote << 'END'
set -e
rm -rf "services/$1.next"
mkdir -p "services/$1.next"
END
scp -qr -i "$key" build/. "ubuntu@$hostname:services/$service.next"

printf "\n----> Installing and swapping\n"
# (in braces, so that all of it has arrived before any of it runs)
remote << 'END'
{
service=$1 port=$2
. ~/.nvm/nvm.sh        # node, npm and pm2 are only on the path of interactive shells
set -e
cd ~/services
(cd "$service.next" && npm ci --omit=dev --no-audit --no-fund < /dev/null && node --check index.js && node --check app.js)

restart() {
    if pm2 describe "$service" > /dev/null 2>&1; then pm2 restart "$service" > /dev/null
    else (cd "$service" && pm2 start index.js --name "$service" > /dev/null) && pm2 save > /dev/null; fi
}
# it only starts listening once it has reached the database
answers() {
    for _ in $(seq 20); do sleep 1; curl -sf -o /dev/null "http://localhost:$port/" && return 0; done
    return 1
}

rm -rf "$service.previous"
[ ! -d "$service" ] || mv "$service" "$service.previous"
mv "$service.next" "$service"
restart
if answers; then echo "$service is live"; exit 0; fi

echo "The new version doesn't answer:"
tail -n 15 ~/.pm2/logs/"$service"-error.log || true
[ -d "$service.previous" ] || exit 1
mv "$service" "$service.failed"
mv "$service.previous" "$service"
restart
answers && echo "Went back to the previous version. The new one is in services/$service.failed" || echo "The previous version doesn't answer either."
exit 1
}
END
