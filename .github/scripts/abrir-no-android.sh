#!/usr/bin/env bash
# Instala o APK num emulador, abre e confere que o app continua de pe.
#
#   abrir-no-android.sh <arquivo.apk> <pasta-da-prova>
#
# Falha quando o processo morre, quando o Android registra uma excecao fatal ou
# quando a tela de entrada nao aparece. Deixa a foto da tela e o registro na
# pasta da prova.
set -euo pipefail

APK="$1"
PROVA="$2"
APP=br.com.eibuddy.app
IMAGEM='system-images;android-35;google_apis;x86_64'
SDK="${ANDROID_HOME:?ANDROID_HOME nao definido}"
FERRAMENTAS="$SDK/cmdline-tools/latest/bin"
export PATH="$SDK/platform-tools:$SDK/emulator:$FERRAMENTAS:$PATH"
export ANDROID_AVD_HOME="$HOME/.android/avd"
mkdir -p "$PROVA" "$ANDROID_AVD_HOME"

# `yes` morre com SIGPIPE quando o sdkmanager termina; com pipefail isso
# derrubaria o script depois de tudo ter dado certo.
(yes || true) | sdkmanager --licenses > /dev/null || true
sdkmanager --install platform-tools emulator "$IMAGEM" > /dev/null

echo no | avdmanager create avd --force --name prova --package "$IMAGEM" --device pixel_6 > /dev/null
emulator -avd prova -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect \
  -memory 3072 > "$PROVA/emulador.txt" 2>&1 &
trap 'adb emu kill > /dev/null 2>&1 || true' EXIT

timeout 300 adb wait-for-device
echo 'esperando o Android ligar'
timeout 300 bash -c 'until [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d "\r")" = 1 ]; do sleep 2; done'
adb shell settings put global window_animation_scale 0
adb shell settings put global transition_animation_scale 0
adb shell settings put global animator_duration_scale 0

adb install "$APK"
adb logcat -c
adb shell am start -W -n "$APP/.MainActivity"

# A arvore da tela e lida ate aparecer o botao de entrar. O emulador sem
# aceleracao demora; por isso a espera e por conteudo, e nao por tempo fixo.
achou=nao
for _ in $(seq 1 40); do
  adb shell uiautomator dump /sdcard/tela.xml > /dev/null 2>&1 || true
  adb shell cat /sdcard/tela.xml > "$PROVA/tela.txt" 2>/dev/null || true
  if grep -qi 'text="Entrar"\|content-desc="Entrar"' "$PROVA/tela.txt"; then
    achou=sim
    break
  fi
  sleep 3
done

adb exec-out screencap -p > "$PROVA/abertura.png" || true
adb logcat -d > "$PROVA/registro.txt" || true

if grep -A 25 "FATAL EXCEPTION" "$PROVA/registro.txt"; then
  echo '::error::O app fechou sozinho ao abrir.'
  exit 1
fi
if ! adb shell pidof "$APP" > /dev/null; then
  echo '::error::O app nao esta mais em execucao.'
  exit 1
fi
if [ "$achou" != sim ]; then
  echo '::error::A tela de entrada nao apareceu.'
  exit 1
fi
echo 'O app abriu e mostrou a tela de entrada.'
