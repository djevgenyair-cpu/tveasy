#!/usr/bin/env bash
# Временная проверка больших картинок: big-image.sh old.apk new.apk
set -uo pipefail
PKG=ru.tveasy.player
mkdir -p shots pics
command -v convert >/dev/null || (sudo apt-get update -q; sudo apt-get install -yq imagemagick) >/dev/null
# Как файл клиента: 8000x4500, прогрессивный JPEG 4:4:4, с деталями по всему полю.
convert -size 2000x1125 plasma:orange-yellow -resize 8000x4500! +noise Gaussian -sampling-factor 4:4:4 -interlace JPEG -quality 80 pics/big.jpg || true
[ -s pics/big.jpg ] || convert -limit memory 6GiB -limit area 1GP -limit width 32KP -limit height 32KP -size 8000x4500 gradient:orange-yellow -sampling-factor 4:4:4 -interlace JPEG -quality 80 pics/big.jpg
convert pics/big.jpg -resize 3840x2160 -interlace none -quality 92 pics/4k.jpg
convert -size 1920x1080 xc:blue pics/small.png
identify pics/*; ls -l pics
(cd server && npm ci --omit=dev >/dev/null)
S=http://127.0.0.1:8080/api
timeout 300 adb wait-for-device
for _ in $(seq 300); do [ "$(adb shell getprop sys.boot_completed | tr -d '\r')" = 1 ] && break; sleep 1; done
sleep 15; adb root; sleep 4; adb wait-for-device
adb shell 'grep -E "MemTotal|MemAvailable" /proc/meminfo; getprop ro.build.version.release'
adb shell dumpsys SurfaceFlinger | grep -m2 -iE 'GLES|max_texture' 
run() { # имя, apk, картинка
  echo "=================== $1"
  rm -rf /tmp/d; mkdir /tmp/d
  DATA_DIR=/tmp/d PORT=8080 DISCOVERY=off LICENSE_PORTAL_URL= ADMIN_LOGIN=a@b.ru ADMIN_PASSWORD=pass-1234 node server/src/index.js >/tmp/srv.log 2>&1 & SRV=$!
  sleep 3
  T=$(curl -fsS -H 'content-type: application/json' -d '{"login":"a@b.ru","password":"pass-1234"}' $S/admin/login | jq -r .token)
  api() { curl -sS -X "$1" -H "authorization: Bearer $T" -H 'content-type: application/json' ${3:+-d "$3"} "$S/admin$2"; }
  up() { curl -sS -H "authorization: Bearer $T" -F "file=@$1;type=$2" $S/admin/media | jq .id; }
  A=$(up pics/small.png image/png); B=$(up "$3" image/jpeg)
  P=$(api POST /playlists '{"name":"p"}' | jq .id)
  api PUT /playlists/$P "{\"name\":\"p\",\"items\":[{\"mediaId\":$A,\"duration\":8},{\"mediaId\":$B,\"duration\":8}]}"; echo
  adb uninstall $PKG >/dev/null 2>&1; adb install -r -g "$2" | tail -1
  adb shell appops set $PKG SYSTEM_ALERT_WINDOW allow
  U=$(adb shell stat -c %U /data/data/$PKG | tr -d '\r')
  echo "<?xml version='1.0' encoding='utf-8' standalone='yes' ?><map><string name=\"flutter.serverUrl\">http://10.0.2.2:8080</string></map>" > /tmp/p.xml
  adb push /tmp/p.xml /data/local/tmp/p.xml >/dev/null
  adb shell "mkdir -p /data/data/$PKG/shared_prefs; cp /data/local/tmp/p.xml /data/data/$PKG/shared_prefs/FlutterSharedPreferences.xml; chown -R $U:$U /data/data/$PKG/shared_prefs; restorecon -R /data/data/$PKG; chmod 771 /data/data/$PKG/shared_prefs; chmod 660 /data/data/$PKG/shared_prefs/*"
  adb logcat -c
  adb shell am start -n $PKG/.MainActivity >/dev/null
  for _ in $(seq 40); do CODE=$(api GET /displays/pending | jq -r '.[0].pairCode // .[0].code // empty'); [ -n "$CODE" ] && break; sleep 1; done
  api GET /displays/pending; echo
  api POST /displays/pair "{\"code\":\"$CODE\",\"pairCode\":\"$CODE\",\"name\":\"tv\",\"playlistId\":$P}"; echo
  D=$(api GET /displays | jq '.[0].id'); api GET /displays | head -c 400; echo
  sleep 20
  START=$(date +%s%N); PIDS=""
  for i in $(seq 90); do
    adb exec-out screencap -p > /tmp/s.png
    C=$(convert /tmp/s.png -resize 1x1! -format '%[fx:int(255*r)],%[fx:int(255*g)],%[fx:int(255*b)]' info: 2>/dev/null)
    PID=$(adb shell pidof $PKG | tr -d '\r')
    M=$(adb shell "grep -E 'VmHWM|VmRSS' /proc/$PID/status" 2>/dev/null | tr -s '\t \r\n' ' ')
    echo "$(( ($(date +%s%N)-START)/1000000 ))мс $C pid=$PID $M"
    [ $((i%10)) = 0 ] && convert /tmp/s.png -resize 480x "shots/$1-$i.png"
    [ $(( ($(date +%s%N)-START)/1000000000 )) -gt 50 ] && break
  done
  adb logcat -d | grep -iE 'flutter|lowmemorykiller|lmkd|OutOfMemory|FATAL|texture|has died|Impeller' | grep -v chatty | tail -30
  adb shell am force-stop $PKG
  kill $SRV; sleep 1
}
run old-big "$1" pics/big.jpg
run old-4k "$1" pics/4k.jpg
run new-big "$2" pics/big.jpg
run new-4k "$2" pics/4k.jpg
