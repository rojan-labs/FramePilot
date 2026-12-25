# Sound decoded a stretch at a time

Four seconds of black with a rising tone, for `tests/e2e/specs/audio-stretch-decode.spec.ts` and
`apps/web-editor/src/preview/demux/aac-track.test.ts`. Between them: an ordinary MP4, a QuickTime
file (which nests the codec's description) in mono at 44.1 kHz, and 5.1.

`-aac_pns 0` matters. By default ffmpeg's encoder writes noise as "noise goes here" and the decoder
makes it up as it goes, so a decode that starts mid-file has other noise of the same level and could
not be compared sample by sample.

```sh
S='0.4*sin(2*PI*(300+900*t)*t)+0.1*sin(2*PI*7100*t)|0.4*sin(2*PI*(2500-200*t)*t)'
V=(-f lavfi -i color=c=black:s=64x64:r=30:d=4)
X=(-c:v libx264 -c:a aac -aac_pns 0 -fflags +bitexact -flags:v +bitexact -flags:a +bitexact -map_metadata -1)
ffmpeg $V -f lavfi -i "aevalsrc=$S:d=4:s=48000" $X -b:a 64k stereo-48k.mp4
ffmpeg $V -f lavfi -i "aevalsrc=${S%%|*}:d=4:s=44100" $X -b:a 48k mono-44k.mov
ffmpeg -f lavfi -i "aevalsrc=$S:d=4:s=48000" \
  -filter_complex "pan=5.1|c0=0.7*c0|c1=0.7*c1|c2=0.5*c0|c3=0.1*c1|c4=0.3*c0|c5=0.4*c1" \
  $X -b:a 160k surround-48k.mp4
```
