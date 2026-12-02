#!/usr/bin/env bash
# Собирает ролик из слайдов анонса.
#
#   ./announce/make-video.sh                        # 6 слайдов, 33 с, музыка → osu-anons-1080x1350.mp4
#   ./announce/make-video.sh square                 # квадрат 1080×1080
#   ./announce/make-video.sh square mute            # без звука → *-silent.mp4
#   ./announce/make-video.sh portrait mute short     # 4 слайда по 3.6 с, без звука → *-silent-short.mp4
#   ./announce/make-video.sh story                  # вертикаль 1080×1920 (Telegram, 9:16)
#
# Слайды: announce/slide-N.png (портрет) или announce/square-N.png.
# Музыка: announce/music.mp3 (генерируется announce/make-music.py).
set -euo pipefail

MODE="${1:-portrait}"          # portrait | square | story
SOUND="${2:-sound}"            # sound | mute
LENGTH="${3:-long}"            # long (6 слайдов) | short (4 слайда, ~13 с)
DIR="$(cd "$(dirname "$0")" && pwd)"

if [ "$MODE" = "square" ]; then
  PREFIX="square"
  SIZE="1080:1080"
  OUT="osu-anons-1080x1080"
elif [ "$MODE" = "story" ]; then
  PREFIX="story"
  SIZE="1080:1920"
  OUT="osu-anons-1080x1920"
else
  PREFIX="slide"
  SIZE="1080:1350"
  OUT="osu-anons-1080x1350"
fi

if [ "$LENGTH" = "short" ]; then
  # короткая версия: обложка → поиск → цвета → финал, отдельные PNG без счётчика «N / 6»
  PREFIX="$PREFIX-short"
  IDX=(1 2 3 4)
  CLIP=3.6
  XFADE=0.5
  OUT="$OUT-short"
else
  IDX=(1 2 3 4 5 6)
  CLIP=6.0
  XFADE=0.6
fi

if [ "$SOUND" = "mute" ]; then
  OUT="$OUT-silent"
fi
OUT="$DIR/$OUT.mp4"

COUNT=${#IDX[@]}
FPS=25

for i in "${IDX[@]}"; do
  [ -f "$DIR/${PREFIX}-${i}.png" ] || { echo "нет $DIR/${PREFIX}-${i}.png" >&2; exit 2; }
done

MUSIC=""
if [ "$SOUND" != "mute" ]; then
  if [ -f "$DIR/music.mp3" ]; then
    MUSIC="$DIR/music.mp3"
  elif [ -f "$DIR/music.wav" ]; then
    MUSIC="$DIR/music.wav"
  else
    echo "нет music.mp3/music.wav — сначала python3 announce/make-music.py" >&2
    exit 2
  fi
fi

INPUTS=()
for i in "${IDX[@]}"; do
  INPUTS+=(-loop 1 -t "$CLIP" -i "$DIR/${PREFIX}-${i}.png")
done

# цепочка переходов: [v0][v1]xfade → [x1]; [x1][v2]xfade → [x2]; …
FILTER=""
for n in $(seq 0 $((COUNT - 1))); do
  FILTER+="[$n:v]scale=$SIZE,setsar=1,fps=$FPS,format=yuv420p[v$n];"
done
PREV="v0"
for n in $(seq 1 $((COUNT - 1))); do
  OFFSET=$(python3 -c "print(round($n * ($CLIP - $XFADE), 3))")
  FILTER+="[$PREV][v$n]xfade=transition=fade:duration=$XFADE:offset=$OFFSET[x$n];"
  PREV="x$n"
done
TOTAL=$(python3 -c "print(round($COUNT * $CLIP - ($COUNT - 1) * $XFADE, 3))")
OUTFADE=0.8
[ "$LENGTH" = "short" ] && OUTFADE=0.5
FILTER+="[$PREV]fade=t=out:st=$(python3 -c "print(round($TOTAL - $OUTFADE, 3))"):d=$OUTFADE[vout];"

if [ "$SOUND" = "mute" ]; then
  ffmpeg -y -hide_banner -loglevel error \
    "${INPUTS[@]}" \
    -filter_complex "$FILTER" \
    -map "[vout]" -an \
    -c:v libx264 -preset medium -crf 20 -pix_fmt yuv420p -movflags +faststart \
    "$OUT"
else
  AFADE_OUT=$(python3 -c "print(round($TOTAL - 2.0, 3))")
  FILTER+="[$COUNT:a]afade=t=in:st=0:d=1.2,afade=t=out:st=$AFADE_OUT:d=2.0,aformat=sample_rates=44100:channel_layouts=stereo[aout]"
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
