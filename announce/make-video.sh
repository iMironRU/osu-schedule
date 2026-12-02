#!/usr/bin/env bash
# Собирает ролик из слайдов анонса: 6 картинок + фоновая музыка.
#
#   ./announce/make-video.sh              # вертикальный 1080×1350 → osu-anons-1080x1350.mp4
#   ./announce/make-video.sh square       # квадратный 1080×1080 → osu-anons-1080x1080.mp4
#   ./announce/make-video.sh square mute  # без звука → osu-anons-1080x1080-silent.mp4
#
# Слайды: announce/slide-N.png (портрет) или announce/square-N.png.
# Музыка: announce/music.wav (генерируется announce/make-music.py).
set -euo pipefail

MODE="${1:-portrait}"
SOUND="${2:-sound}"          # mute — ролик без дорожки (для площадок, где музыка мешает)
DIR="$(cd "$(dirname "$0")" && pwd)"

if [ "$MODE" = "square" ]; then
  PREFIX="square"
  SIZE="1080:1080"
  OUT="$DIR/osu-anons-1080x1080.mp4"
else
  PREFIX="slide"
  SIZE="1080:1350"
  OUT="$DIR/osu-anons-1080x1350.mp4"
fi
if [ "$SOUND" = "mute" ]; then
  OUT="${OUT%.mp4}-silent.mp4"
fi

COUNT=6
CLIP=6.0        # длительность одного слайда
XFADE=0.6       # перекрёстное затухание
FPS=25

for i in $(seq 1 $COUNT); do
  [ -f "$DIR/$PREFIX-$i.png" ] || { echo "нет $DIR/$PREFIX-$i.png" >&2; exit 2; }
done
if [ "$SOUND" != "mute" ] && [ -f "$DIR/music.mp3" ]; then
  MUSIC="$DIR/music.mp3"
elif [ "$SOUND" != "mute" ] && [ -f "$DIR/music.wav" ]; then
  MUSIC="$DIR/music.wav"
elif [ "$SOUND" != "mute" ]; then
  echo "нет music.mp3/music.wav — сначала python3 announce/make-music.py" >&2
  exit 2
else
  MUSIC=""
fi

INPUTS=()
for i in $(seq 1 $COUNT); do
  INPUTS+=(-loop 1 -t "$CLIP" -i "$DIR/$PREFIX-$i.png")
done

# цепочка переходов: [v0][v1]xfade → [x1]; [x1][v2]xfade → [x2]; …
FILTER=""
for i in $(seq 0 $((COUNT - 1))); do
  FILTER+="[$i:v]scale=$SIZE,setsar=1,fps=$FPS,format=yuv420p[v$i];"
done
PREV="v0"
for i in $(seq 1 $((COUNT - 1))); do
  OFFSET=$(python3 -c "print(round($i * ($CLIP - $XFADE), 3))")
  FILTER+="[$PREV][v$i]xfade=transition=fade:duration=$XFADE:offset=$OFFSET[x$i];"
  PREV="x$i"
done
TOTAL=$(python3 -c "print(round($COUNT * $CLIP - ($COUNT - 1) * $XFADE, 3))")
FILTER+="[$PREV]fade=t=out:st=$(python3 -c "print(round($TOTAL - 0.8, 3))"):d=0.8[vout];"
if [ "$SOUND" = "mute" ]; then
  ffmpeg -y -hide_banner -loglevel error \
    "${INPUTS[@]}" \
    -filter_complex "$FILTER" \
    -map "[vout]" -an \
    -c:v libx264 -preset medium -crf 20 -pix_fmt yuv420p -movflags +faststart \
    "$OUT"
else
  FILTER+="[$COUNT:a]afade=t=in:st=0:d=1.2,afade=t=out:st=$(python3 -c "print(round($TOTAL - 2.0, 3))"):d=2.0,aformat=sample_rates=44100:channel_layouts=stereo[aout]"
  ffmpeg -y -hide_banner -loglevel error \
    "${INPUTS[@]}" -i "$MUSIC" \
    -filter_complex "$FILTER" \
    -map "[vout]" -map "[aout]" \
    -c:v libx264 -preset medium -crf 20 -pix_fmt yuv420p -movflags +faststart \
    -c:a aac -b:a 160k \
    -shortest "$OUT"
fi

ffprobe -hide_banner -loglevel error -show_entries format=duration,size -of default=nw=1 "$OUT"
echo "→ $OUT"
