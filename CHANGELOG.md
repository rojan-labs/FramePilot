# Changelog

All notable changes to FramePilot are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] - 2027-01-01

### Added

- FramePilot updates itself. When a new version is out, an Update button appears in the top bar: download it, then
  restart when you are ready. What is new in that version is right there, before you download it. Settings has a new
  About section with your version, a check for updates and the same notes.

### Fixed

- The installed app finds new versions. The check failed silently in every earlier release, so 0.1.1 and older never
  say that an update is out and have to be updated by hand.
- The installed app shows its logo again, and the effect and transition thumbnails and the export text font load: the app asked for these files by a path that only the development server answers.

### Changed

- AI: corrections and later steps of an edit cost less. The assistant is sent the whole project once and then only
  what changed, instead of the whole project again on every step.
- AI: the assistant's editing playbooks say the same things in fewer words, so every step of an edit costs less.
- AI: every step of an edit sends about a quarter less instruction text, so a small correction costs less. What the
  assistant can do is unchanged.

## [0.1.1] - 2026-12-30

### Fixed

- Background removal shows in the preview for footage that is not 30 fps. The preview plays a 30 fps copy of the
  video and looked each cut-out up by that copy's frame number, so a finished cut-out of 60 fps footage was left
  out and the monitor said "Processing background removal". Exports were always right.
- When a cut-out really has nothing for a moment, the monitor says "Background not removed at this moment".

## [0.1.0] - 2026-12-30

### Added

- AI: the assistant hears when one voice is quieter than another. A loudness check now also compares every speaking clip, by its words alone, and says which ones stand off the rest and by how much, so it can level two people in one podcast recording in a single step.
- AI: the assistant can turn one recording of a video call into a designed two-person frame, with both people cropped out, level with each other and on your show's colour, instead of two bare crops side by side.
- AI: a quote on screen can appear exactly while its words are spoken; the assistant no longer has to type the time. It is also told when a quote shows too early or too late, or differs from what was transcribed, and again when a later cut moves the speech.
- AI: the assistant knows which part of each clip is already in your film and which part is not. Ask for more of a place or a person and it can use the rest of a long take, instead of telling you every shot is used. It also sees when the same seconds play twice.
- AI: tracks the assistant opens are named for what they hold, such as cutaway, music, titles or effects, and an extra track opened because the first was full keeps its dialogue, music or effects label, so ducking and level checks still find it. The assistant also sees the effects on an effects track, which it used to read as empty.
- AI: choose the model where you write the message. A button in the message box lists the models of every provider you have connected, and a second one sets how hard the model thinks: Automatic, or Low up to Max, only the levels that model takes. Search the list, or paste any model id. Settings → AI now holds only what connects a provider: API keys, sign-in and server addresses.
- Home: start a project from its shape. Pick vertical, portrait, square, horizontal or wide on the home screen, or drop your footage anywhere on it and the project takes the footage's shape and frame rate. The new project window shows the frame you are choosing with your footage in it, warns when the picture would have bars, and offers sizes from 720p to 4K, five frame rates and a custom width and height. Your last choice is remembered.
- Timeline: a video on an audio track plays its sound there and shows nothing, in the preview and the export. Drop one on an empty audio track, or ask the assistant for the sound of a place under other pictures. Older projects that had footage on an audio track keep showing it.
- AI: the assistant can take a shot's sound off its picture. The sound goes on an audio track in sync, with its level and fades, and one undo puts it back. It can also bring a line in before its speaker is seen, or let it run on under the next shot.
- AI: the assistant can swap the footage of a shot in place. The new footage takes the old shot's place, length, speed, colour, framing, movement and transitions. Cut-outs and tracked masks made for the old footage are taken off, a silent shot stays silent, and undo brings the old shot back exactly.
- AI: vertical crops keep the subject in the frame. On a Mac, FramePilot now finds where the subject is in each piece of footage, so when the assistant places a wide shot in a vertical project the crop holds the rider, the hiker or the plane instead of the middle of the picture. It also tells you when a crop cuts the subject off. Footage where nothing stands out stays centred, and a crop you or the assistant chose is never moved. Needs macOS 14 or newer.
- Colour: correct part of a shot on top of its grade. Balance the shot, then darken the sky, brighten a face, and so on, up to four masked corrections. Inspector → Color lists them, and you can adjust or remove each one there. You can also ask the assistant, which can make one stronger or weaker, reorder them, and take one off. The preview and the export draw them the same way. (#159)
- Timeline: you can watch the assistant edit. A new clip appears as a skeleton that a light crosses before the clip shows, a changed clip gets one sweep of light, and a removed clip gives way where it stood. When one edit touches many clips they play in a quick wave along the timeline. While the assistant works, a light travels along the timeline's top edge. With reduced motion turned on, touched clips only fade.
- Timeline: the view follows the assistant. When it edits a part of the timeline you cannot see, the timeline goes there. As soon as you scroll, zoom, drag or move the playhead, the view is yours until the next run, and an edit out of sight only lights the edge it is behind.
- Text: **Typewriter**. Pick it as a text overlay's In and the words type themselves in, letter by letter, for as long as you set. The layout stays still while it types, multi-font lockups type line by line, and the export matches the monitor. You can also ask the assistant for it. (#152)
- Text: **Your styles**. Select a text overlay you have tuned and save its look as your own style, then add it, apply it, rename it or delete it from the top of the Styles tab, in any project. (#145)
- Editor: a full visual pass. One typeface (Geist) for all interface text, layered shadows that make menus and dialogs float, and one press, hover and focus behaviour for every button. Menus grow out of the control that opened them, dialogs rise into place, and notifications settle in. Scrollbars are thin and stay out of the way.
- Editor: while the assistant works, the message box carries a slow travelling light, and a small animated orb next to the status shows what kind of work it is doing (searching, planning, editing). Both stop when the run ends. With reduced motion turned on, only the status text shows.
- Editor: the AI panel shows a short tip when your setup works against you: the offline mock is selected (it cannot edit), Chat is open on a project with no transcript, or you edit with Claude without a TwelveLabs key (TwelveLabs has a free plan and lets Claude see your footage more accurately). Each tip has one button that fixes it, and dismissing a tip keeps it away.
- AI: the assistant can cut spoken filler such as "you know", "I mean", "kind of" or an opening "so", as well as "um" and "uh". It reads each one in its sentence and takes out only the ones that add nothing, or all of them when you ask for that. A plain filler pass still removes only the hesitation sounds, and the assistant now knows what was left in. English only for the phrases.
- Export: Hindi, Arabic, Hebrew, Thai and other scripts whose letters join, stack or run right to left are now exported the way the preview shows them, in captions, text overlays and badge labels. Right-to-left lines are laid out from the right, and an English name or a number inside one keeps its own order. Karaoke highlights and the typewriter start from the right too. Captions in these scripts may break at a different word than before; all other text is unchanged. If a copy of the app cannot shape text, the Export dialog says which captions are affected and when the first one appears, and you can still export. (#172)
- AI: the assistant can look through your whole cut in one go, numbered pictures of every shot with captions on, exactly as it will export. A cut of up to 34 shots is seen right to the last one, and the assistant keeps track of which shots it has not looked at since they changed. It is now expected to do that on a finished piece, once it is put together and again before it reports back, and to fix what it sees instead of telling you it has not been checked.

- Website: the download page links each installer directly (macOS Apple Silicon and Intel, Windows, Linux .deb and AppImage), so downloading no longer goes through GitHub. Download buttons across the site fetch the right installer for Mac and Windows visitors.
- Website: one-line terminal installers, `curl -fsSL <site>/install.sh | sh` for macOS and Linux and `irm <site>/install.ps1 | iex` for Windows. Both verify the download against the release's SHA-256 sums.
- Website: every page picks up the motion layer. Page headers rise in, the nav highlight slides between links, docs code blocks have copy keys, blog posts show reading progress, the changelog marks the latest release, and pricing and thank-you get drawn ticks.
- Website: every button, toggle, card and chip responds the same way. Each lifts on hover, gives a little when pressed, and has a visible keyboard focus. The hero download button glows softly from inside.

### Changed

- AI graphics: the assistant chooses a typeface and colour from the film and the brief instead of the same loud look every time, keeps to one type system per film, and treats outlines, boxes and shadows as a last resort for legibility. It also sees a summary of the type, shapes, stickers and outlines it has added while it can still change them.
- AI graphics: outlines round a cut-out are thin unless a thick one is asked for, and when the assistant looks for stickers and shapes it sees how each one is drawn.
- Remove background no longer processes two seconds of unseen footage on each side of a clip: it covers the longest transition the app offers and at least half a second for trims. A freeze frame processes only that moment, about seven times faster in our test.
- AI: a long background removal no longer makes the next step pay to send the whole conversation again. The prompt cache is kept for up to about 50 minutes while the run's own tools work.
- AI: measuring loudness after an edit that only changes the picture reuses the sound already composed (1.3 s instead of 9.5 s on a 53-second edit).
- AI: the context indicator says when older run history was summarised to make room.
- AI masking: cutting out the same subject again after trimming the clip or placing the shot twice reuses the finished cut-out.
- AI masking: finding mask targets is about three times faster, and fast background removal takes about a quarter less time with identical results (the latter needs the next Smart Mask pack).
- AI: checking how loud an edit is takes a few seconds instead of up to a minute, and checking the voice, music and effects after the mix takes under a second each. Clips with a speed ramp also get ready faster in frame checks and exports.
- AI: with your Claude login, a step that takes several minutes, such as removing a background, no longer makes the next step pay for the whole edit so far again.
- AI: edits through your Claude login cost less, because what the assistant keeps in memory between steps is now stored at a lower rate.
- AI: the assistant now judges a colour cast by what should be grey in a shot, such as gravel, cloud or snow, instead of the average of the whole picture. Green hills no longer hide a magenta tint, matching two shots no longer tints one with the other's subject when both have something grey in them, and removing a cast leaves the subject its colour.
- Media: long footage is ready much sooner on a Mac. The preview copy of an H.264 file up to 1080p is made on the processor instead of the video decoder, which was the slow part. 4K clips get their thumbnails sooner too. Preview copies you already have are kept.
- Media: the waveform and thumbnails of a long clip appear within seconds instead of after its preview copy, and the bin shows how far the preview copies have got. Removing a clip stops the work on it.
- Media: imported files keep the name you gave them. The bin, the timeline and the assistant all use it, even when the project stores the file under another name, such as `ro_2.mp4` for a second import of `ro.mp4`. Hover the name in the bin to see the stored one. Files imported before this version keep showing their stored name. (#171)
- Timeline: zooming and scrolling do far less work per clip on screen.
- Export: faster, most of all with captions, stickers or other layers on screen. The picture is unchanged.
- Export: an edit with b-roll, a colour grade and burned captions exports in about half the time (8 seconds at 1080p took 14 seconds before and 6 now, on a busy M1 Pro) and a 4K export holds about a third of the memory. The picture is unchanged.
- Export: 4K edits with cuts and b-roll export about 40% faster again (8 seconds took 16 seconds before and 9 now, on an M1 Pro), most of all when b-roll covers a colour-graded shot, and use less memory when the cuts are short. The picture is unchanged.
- Timeline: moving the playhead no longer redraws the timeline.
- Editor: long projects open faster. The time ruler no longer draws the whole sequence before it knows what is on screen.
- Editor: edits and undo on long captioned projects render in about half the time.
- Editor: long projects are much faster to work in. On an hour-long edit with 3,150 clips and captions, dragging a clip is about 6 times faster, scrolling 4 times and zooming 6 times, and playback no longer drops to a few frames a second.
- Editor: the editor uses far less memory on projects with a lot of footage. The monitor kept the sound of every clip's whole file ready to play; it now keeps the sound around the playhead, about ten minutes of it, and reads more as you go. After a jump to a distant part of a long project, the picture shows first and its sound can take a moment to join. Smaller projects keep everything ready, as before.
- Editor: memory no longer grows with every video file on the timeline. The monitor kept each file of up to 256 MB in memory; it now keeps 256 MB of them in all and reads the others from disk as they play. Projects with less footage than that work as before. Moving the playhead inside a long recording with few keyframes, such as a screen recording over 256 MB, could stop with an error; that is fixed.
- Editor: opening and playing a project with long recordings takes less memory at its peak. To play a few minutes of a recording's sound the monitor used to read and decode the whole file; it now decodes only the part it needs. Recordings over 256 MB, which played without sound in the monitor, now have it. Both apply to files with ordinary AAC sound, which covers preview copies, phones and most cameras.
- AI: the assistant remembers what it said and what it looked at for the whole edit. Its own words and the pictures it was shown stay with it from step to step, so it no longer has to look at the same shot again to know what is in it. On a very long edit the oldest pictures make room for new ones.
- AI: an applied edit is stored and sent to the panel without two full copies of the timeline. On a captioned project each edit in a conversation was several hundred kilobytes; it is now the patch plus a few hundred bytes. (#170)
- **Electron 45.** The desktop app moves from Electron 42 to 45, with that line's Chromium security fixes. Electron 44 drops macOS 12, so FramePilot now needs macOS 13 (Ventura) or newer.
- Desktop: Open Project starts in your projects folder. Electron 43 stopped remembering the last folder, so the dialog would otherwise open in Downloads.
- Export: renders run on ffmpeg 9.0 (imageio-ffmpeg 0.8, up from ffmpeg 7.1).
- Every dependency to its latest release: React 19, TypeScript 6, Vite 8, Vitest 5, ESLint 10, jsdom 31, framer-motion 15, lucide-react 1, Next 16 and shiki 4 for the website, numpy 2.5 and mypy 2.5 in the engine. TypeScript stays on 6: TypeScript 7 ships no JavaScript API, so the lint and Next toolchains cannot load it.

### Fixed

- Removing a background or making a mask no longer sometimes fails with "The Smart Mask pack stopped unexpectedly" after the work is done. When a pack really does stop, the message says why. Local packs also no longer send ONNX Runtime usage data to Microsoft.
- Text overlays no longer get a thick black border nobody asked for. Text with no outline is drawn as clean letters in the export and the preview, in the same place and at the same size; add an outline in the Text panel if you want one.
- On 59.94 fps footage, exports no longer show the wrong source frame on the first frame of a cut or throughout a freeze, and cut-outs line up with their background there. The frames the assistant looks at show the same frame as the export.
- The outline around a cut-out person is smooth and even, in the preview and the export.
- Asking for a text outline by colour or width alone draws a thin outline instead of nothing.
- Fast background removal of a freeze frame could cut holes in the subject because of footage outside the shot.
- The second half of a split shape can be restyled, by the assistant and in the Inspector.
- AI: a treated copy of a shot now lands behind its cut-out subject. The assistant asked for it on the right track and was refused when the copy ended on a cut; it now goes behind the subject whichever track is named, and the assistant is told where.
- AI masking: automatic background removal looks for the subject in the middle of the shot, so it no longer reports "no main subject" or cuts out a parked car when someone is plainly in view.
- AI masking: finding what to mask understands "skateboarder" and other words for people, and no longer asks which person you meant because of a distant passer-by.
- AI masking: measuring where a subject sits reads the right frames on speed-ramped and frozen shots.
- AI: the assistant can put a treated copy of a shot behind its own cut-out, for example the subject in colour over a blurred black and white background.
- AI: recalling a reading that an edit made out of date returns the current one, and reading a clip shows its grade and blur values.
- AI: the assistant no longer reports black bars on footage that fills the frame when only some clips have a punch-in crop.
- AI: playbooks loaded while answering a question now reach the model.
- AI: closing the laptop during an edit no longer uses up the run's checking allowance or time limit, fails looks that were still working, or stops background removal and tracking as stalled.
- AI: a run's cost includes model calls that were stopped, failed or retried.
- AI: the "Skipped" list no longer names a change that was made on the next try.
- Desktop: a run reopened from the sidebar keeps showing live updates when nothing happens for more than a minute, for example during a long background removal.

- AI: asking where a very large title fits behind a person no longer fails with an error. When the title is taller than the frame, the assistant is told so and asked for a smaller size.
- AI: the assistant no longer runs out of its allowance for looking at and measuring your film part-way through a long edit. Looks it asked for together were each counted in full.
- AI: an edit through your Claude login no longer sometimes reads the whole project a second time in one step, which made that step slow and cost twice as much.
- AI edits cost less with Claude: when the assistant reads one of its editing guides partway through an edit, the whole edit so far is no longer billed again.
- AI edits cost less with Claude: the assistant has all its tools from the first step, so picking up new ones no longer bills the whole edit so far again.
- AI edits cost less: after a step where the agent looked at frames, the run history is no longer billed again in full on the following steps.
- Player: the pause icon stays visible while a video plays. It used to turn white on the white button.
- Split screens, grids and picture in picture no longer show a thin black line between or beside the pictures, in the monitor or the export, and slow zooms hold their centre.
- AI: matching the colour of a cropped shot measures the part you see. Two people cropped out of one call recording used to be measured as the whole call screen, so the assistant was told they already matched.
- Export: a cropped or reframed shot now fills the frame to every edge. Some exported with a thin black line down the sides that the preview never showed.
- Titles set in two or more lines hold together: the Cinematic, Documentary, Serif + wide, Wedding, Editorial and Testimonial styles set the supporting line closer to the headline, and the assistant can change one line's size, spacing or gap without splitting the title.
- Transcripts: word times now match the sound, with local speech-to-text and with TwelveLabs. Silence removal no longer skips real pauses because a word seemed to be in them, and cuts and captions land closer to the words. Transcribe a clip again to get the new times.
- Transcripts: local speech-to-text writes English in sentences even when a recording starts in the middle of one, and no longer fills music or end credits with a line it keeps repeating.
- Titles, logos, stickers and cut-outs now move as one piece as they enter and leave. Before, a still copy of their shape could stay behind while the picture moved.
- Titles, logos and stickers that zoom, spin, stretch or slide in are no longer cut off at an invisible box, and a blur exit now softens them instead of making them vanish. A small title that slides in now comes from outside the frame.
- AI: the closing report no longer says shots were chosen without looking at the footage when the assistant had looked at it.
- AI: the assistant is no longer told that a cut in a pause goes through a word. It now goes by the sound, because a transcript's word times are often off by a fifth of a second and sometimes by more than half. Speech with music under it is still judged by the transcript.
- AI: the assistant listens to its own cuts. Where a cut takes the first or last word off a sentence, it is told which word and where the word really ends in the recording, so it can put it back. You can also ask it to listen to any part of the edit. It listens on your computer with the same speech model as local transcription; without that model, it says the cuts were not listened to.
- Export: some exports ended one frame before the timeline did, most often at 25 and 50 fps. Every frame is now in the file.
- AI: the assistant no longer suggests removing a shot that is covered by other pictures but still heard.
- AI: removing filler words and silences follows the sound you hear. When a shot's sound is on its own track, both are cut together, and words only in muted footage are left alone.
- AI: replacing a shot that had no sound keeps the fades set on it.
- AI: when you edit footage that is already cut, such as a finished film or a news reel, the assistant's check no longer reports cuts between two of its shots as jump cuts. It now also notices when a clip begins or ends with a few frames of a neighbouring shot, and says where to trim. An interview that jumps is still reported.
- Export and preview: a clip that starts on a cut in the footage no longer opens with one frame of the shot before it. A start time written to the millisecond, such as 388.958 s for a shot that begins at 388.958333 s, now means that shot's first frame. Projects you already have are corrected too.
- AI: matching the colour of two shots now goes by how they look on screen. Before, two shots from the same recording could be called a match when one had been graded and the other had not, so one stayed cold. The assistant can also read the colour of the whole cut in one go and see which shots stand out.
- AI: the assistant now hears music properly. It gets the right tempo, where each bar starts, which parts are quiet or loud and where the song ends, in the timeline's own seconds, and it is told when a track has no steady beat. After it cuts, it sees how far each cut sits from the beat. Before, it was often given the wrong tempo and cut beside the music.
- Export: a video that ends on a fade to black, a transition out or a music fade no longer fails at the last step and disappears. An export is now refused only when the file is broken. If something may not be what you meant, such as black or silence at the end, the export completes, the file is kept and a short note says what to look at. An export that was cut short while being written is now caught.
- Media: photos and logos are now described and searchable like video clips. FramePilot looked for a frame 2.5 seconds into a still, found none, and left the picture without a description.
- Text: changing the colour, weight or font of a title with several lines now changes every line. Before, a smaller second line kept its own look, so it could stay thin and grey. You can also ask the assistant to restyle one line on its own.
- Text: titles and captions now take the same share of the picture in the preview, in the frames the assistant checks and in the export. Small text used to be drawn larger in a small preview, so it could wrap or overlap there and nowhere else.
- Media: when the service that makes footage searchable by what is on screen shuts down, preparing footage no longer stops at the first file with a message blaming your keys. FramePilot says the service is no longer available, still measures every clip, and still describes it if a vision provider is set up. When the cause is that your NVIDIA account was never given access to the model, it says that instead, and where access is granted.
- Editor: on a project cut from many recordings, a clip from another recording just after the playhead could start without sound for a moment when you pressed play right after a jump. The monitor now gets the sound of the next few seconds ready first, whichever recording it comes from.
- Editor: jumping to another place in a long recording while the monitor was still getting its sound ready could leave you without sound for two or three seconds. It now joins within a fraction of a second.
- Editor: in a project with a lot of long music or narration, pressing play right after opening it or jumping to another place could leave you without sound for several seconds, and the editor used a lot of memory. For MP3 and WAV the monitor now gets only the part around the playhead ready, so sound starts within a fraction of a second. Projects with up to about eleven minutes of sound work as before, and so do unusual files, such as MP3s that iTunes encoded.
- Editor: on a computer whose sound output runs at another rate than the recording, the very last instant of a recording could be silent in the monitor. It now plays.
- Transcription: projects transcribed before October 2026 on this computer can have word times that are off, which makes cuts and captions timed to a word miss. The Transcription panel now says which clips are affected and transcribes them again when you ask. Captions you already made are not touched. The assistant is told too, so it treats those times as estimates. (#179)
- Colour: matching or re-balancing a shot no longer covers up a darkened sky or a brightened face you had already added. Those corrections always draw on top. (#159)
- Colour: deleting the mask of a darkened or brightened area removes that change too. It used to spread over the whole shot. (#159)
- Colour: the Inspector's Light and Color controls change the grade the shot already has, including one the assistant made, instead of adding a second one on top. (#159)
- Masks: copying a mask that limits a grade to another shot brings the grade along. It used to be refused. (#159)
- Export: a grade limited to part of the picture is drawn only there, so a corrected face costs about a tenth of what it did. (#159)
- AI: asking for a look that text or captions already have is now reported as done. For text it used to be listed under "Skipped", and for captions it was counted as an edit that changed nothing.
- AI: removing your own list of filler words now works in Hindi, Arabic and other scripts, where it used to cut every word. Two fillers said back to back no longer clip the start of the word after them.
- AI: matching one shot's colour to another lands much closer. The assistant now renders each graded shot, measures it and corrects it once before applying it, and tells you how close it got. Matches toward dark footage no longer come out far too dark. Evening out brightness and applying a look are checked the same way. (#153)
- MCP server: looking at a source file, a sheet of sources or a stretch of the edit shows what was asked for. Every look other than a single moment used to come back as the first frame of the edit. The pictures now arrive as images; they used to be text no client could show.
- Captions: cues and lines break where a reader would. A cue no longer ends one word before a comma, stands on screen as a lone "and", or runs from one sentence into the next, and phrases such as "for the first time" stay together. Captions you already have change only when you generate them again.
- AI: the assistant knows when footage has black bars built into the picture, such as a widescreen film saved in a 16:9 file. It is told how much of the frame the picture fills, warned when a cut still shows those bars, and warned when captions or titles sit half on the picture and half on a bar. Footage you already imported is measured the next time the assistant runs.
- AI: the assistant's self-check now judges the picture and sound you actually see and hear. It reports a jump cut however much was taken out, unless b-roll, a punch-in or a dissolve hides it, a shot that is on screen for only a flicker, a few black frames between shots, and music that stops dead at the end. It sees these after every edit, while it can still fix them.
- AI: the assistant knows which words each clip of speech plays. After it places or trims one it reads the first and last words, and its self-check now reports a clip that starts or stops inside a word, or that carries a stray word of the next sentence. A 49-second interview cut could end on "yesterday. And" and pass every check.
- Timeline: narrow clips show their first frame again instead of an empty strip, and no longer ask for a missing image each time they scroll into view.
- AI: an edit that goes back to an earlier value is applied. When the assistant set a level, changed it and then set the first one again in the same run, the last change was skipped and reported as already in place.
- Timeline: every edit the assistant makes is highlighted on desktop. Only the first edit of each run was, and on a project with a long history not even that one.
- Timeline: a clip you are dragging stays under the pointer when the assistant's edit lands at the same moment.
- Desktop: undoing the first edit after opening a project is saved at once. An edit made within two seconds of that undo could briefly show a save error.
- AI: checking the finished cut no longer ends a run early. Looking again at a timeline the assistant had just edited counted as going in circles, so a careful last check could be stopped before it was done.
- Export: a long edit with many cuts no longer runs the computer out of memory. The export kept a video and a sound decoder open for every cut until it finished; it now keeps only the ones for the clips playing.
- Timeline: two clips cut from the same recording each show their own waveform. When they were about the same width, one was drawn with the other's.
- AI: the assistant can see the sound and other treatments it put on a clip: level, fades, mutes, speed, crop, colour and transitions. It no longer tells you the music has no fade-out after adding one, or measures the sound again to find out what it set.
- AI: matching colour or evening out exposure works in real light, so dark footage is corrected by the right amount. One stop on a dark shot used to be read as about 0.6. (#153)
- Blend modes: a blended clip that outlasts the picture beneath it draws as itself, in the monitor and the export. The export used to blend it over a frozen last frame and the monitor over black. Exports with a blend mode are also faster, since each frame touches only the clips playing in it. (#160)
- AI: when one edit could not be saved, the summary still lists the edits that were. It used to forget everything the assistant had done before that point. A refusal of the very last edit is now said too, instead of being listed as applied.
- Transitions: the outgoing shot keeps its own speed and opacity while the next one arrives. A slow-motion, reversed, ramped or faded shot used to jump to normal speed and full opacity for the length of the transition. (#161)
- Transitions: a masked or cut-out shot stays masked while the next one arrives, in the monitor and the export. Its whole frame, background included, used to appear for the length of the transition. (#161)
- Background removal: a cut-out follows its subject through a transition at any speed. On a sped-up shot it used to stop partway through a long transition while the picture played on. Cut-outs you already have stay as they are, and the Inspector tells you when one stops short of a transition. (#161)
- Mask tracking: a tracked mask keeps following its subject while the next shot arrives, instead of stopping at the cut. (#161)
- Background removal: fixing a moment with the brush keeps the rest of the cut-out. The new result used to cover only that moment, so it could not replace the old one.
- Export: a tracked mask with no keyframes of its own follows its subject. The export left it where it started while the monitor moved it.
- Media: opening a project finishes preparing clips that were left half done. A clip whose preview was still being made when the app closed never got a waveform or proxy, and long recordings imported before proxies covered them stayed slow to play and silent. (#176)
- AI: the summary no longer reports trouble that was not there. Looking for filler words and finding none reads as an answer instead of a failure, an edit that went through on a second try is no longer listed as one that did not land, and when the assistant explains why it changed nothing, the notice under it no longer suggests something else. Edits that never went through are still listed.
- AI: Resume continues a stopped run on the project as it stands. On desktop it started again from the first step, and in the browser it could apply the earlier edits a second time.
- Browser preview: a styled text overlay shows its own font, weight and colours when it is not selected. It used to fall back to a plain look until you clicked it. The desktop monitor was already right. (#142)
- Text: a mask on a frosted-glass text overlay cuts the glass as well as the words, in the monitor and the export. The blur used to cover the whole chip. (#141)
- Media: understanding a long recording without a TwelveLabs key no longer holds one request open until it times out. Scene detection, frame embedding and local labelling run in the background and are collected a step at a time. (#177)
- AI: an exported conversation and the run logs keep the full arguments of a tool call that failed or warned, so a bug report shows what was asked for. Fields named like a key or password are redacted. (#157)
- AI: grading one shot no longer makes the assistant measure every other shot's colour again. Only readings of the frames the edit repainted are retired. (#158)
- Media: the bin no longer says "Imported" for a file it refused, and a file no longer loses its place when the assistant adds media while it is being imported. (#171)
- AI: the context meter now counts prompt-cached tokens. With Claude it showed only the uncached remainder of each request, so a nearly full window could read as a fifth full.
- AI: a Claude step that proposes several edits at once no longer records its cost as zero tokens.
- Search: Hindi words that share consonants no longer match each other in transcript, marker and caption search. Existing projects are re-indexed the next time they open.
- AI: with OpenAI Codex, cached input is no longer counted twice in a run's cost.
- AI: one-word captions on fast speech no longer fail the assistant's own caption check, which sent it round a regenerate loop.
- Editor: adding a text, shape or clip where another one used to be no longer restyles the one that moved.
- Captions without a background wrap at the same word in the editor as in the export.
- Editor: the media bin's Video, Audio and Images filters no longer cut off their labels.
- Engine: `framepilot validate-render` and `POST /validate-render` no longer time out on files longer than about 20 minutes. The time limit grows with the file.
- Home: with a single project, the screen no longer shows an empty "Recent projects" list and search box under it.
- Website: the docs sidebar highlights the page you are on. It never matched before, because exported URLs end in a slash.
- Settings and the license screen: the setup guide and pricing links open FramePilot's own site. They pointed at framepilot.app, which belongs to another product. Music and stock requests now name the right site too.
- Website: a build without `NEXT_PUBLIC_SITE_URL` now defaults to framepilot.rojanacharya.com instead of framepilot.app, which belongs to another product.

## [0.0.2] - 2026-12-17

A security and maintenance release. No editing behaviour changes.

### Changed

- Editor: one colour now means "on" everywhere. Switches, focus rings, engaged tools and the current time are FramePilot orange in both themes, and the main action buttons are solid black or white. The dark theme no longer mixes in blue.
- **Electron 42.** The desktop app moves from Electron 39 to 42, with that line's Chromium
  security fixes.
- **Dependency security fixes.** Every open Dependabot pull request was merged (npm, uv and
  GitHub Actions), and pnpm overrides pin patched versions of vulnerable transitive packages.
  zod moves to 4.6 (tool schemas sent to the model keep their 3.25 shape), vitest to 4.1, and
  the export engine and smart-mask worker to Pillow 13.
- **Installer size budget 400 → 450 MiB.** The Intel macOS installer is 433 MiB, up from 375 MiB:
  the Claude Agent SDK's bundled CLI grew by 69 MB (0.3.280 → 0.3.346) and Electron 42 adds the
  rest. The check that refuses Capability Pack payload in the base installer is unchanged.

### Fixed

- **Releases get their notes.** The release workflow now creates the draft once, in its own job,
  with the notes from `.github/release-notes/<tag>.md` plus the unsigned install steps. The four
  build jobs used to race to create it, which left empty duplicate drafts and published v0.0.1
  with no notes.

## [0.0.1] - 2026-12-17

First public release. Unsigned installers for macOS (arm64, x64), Windows x64 and Linux x64
(AppImage, deb) on this repository's GitHub Releases.

### Added

- **Add-ons you can install from Settings.** Settings → Storage now lists the add-ons (Capability
  Packs) available for your computer, with their size and privacy facts, and lets you install,
  update or remove each one. You always see a review before anything downloads, and an add-on a
  project still uses can't be removed by accident. (ADR 0206)
- **Add-ons can be published for free.** A pack no longer needs a paid Apple or Windows
  certificate: the signed catalog pins the exact program the app may run, and packs and the
  catalog are hosted on this repository's GitHub Releases instead of a paid bucket. The catalog
  signing key used by CI is vouched for by an offline root key that never leaves the
  maintainer's hands, with new `generate-signing-key`, `delegate` and `verify-catalog` commands
  to set that up. (ADR 0206)
- **A Privacy section in Settings, with a switch for the local diagnostics log.** FramePilot can
  keep a record of crashes to look at when something goes wrong. It stays **off** until you turn
  it on, it is a file on your own machine, and FramePilot never uploads it — the section names
  the file so you can read or delete it. Previously this could only be switched on with an
  environment variable, which an installed app never sees, so in practice it could not be turned
  on at all. Turning it on now takes effect immediately rather than at the next launch.
  (ADR 0205)
- **One page listing everything a maintainer must set up to ship.**
  `docs/runbooks/shipping-setup.md` names every repository variable and secret, which tab it
  goes in, what value it takes, whether it is required, and what breaks without it — plus the
  signing certificates, the Dodo products and where the website's own settings live, the
  Capability Pack root
  key ceremony, and the per-platform clean-machine checks. It replaces hunting through four
  workflow headers and three guides.
- **Your AI provider keys are encrypted on disk.** Keys you paste into Settings → AI are now
  stored the way your license already was: encrypted and tied to your operating-system account,
  through Keychain, DPAPI or the system keyring. Keys saved before this update are re-encrypted
  the first time FramePilot reads them — nothing to re-paste. (ADR 0205)
- **Downloads and update notices come from the FramePilot repository itself.** The repository is
  public, so releases and the update feed live there rather than in a second releases-only
  repository. The README now has install instructions for people who just want to use the app.
  (ADR 0205)
- **The installer carries its third-party notices.** Every build ships
  `THIRD-PARTY-NOTICES.md`, the attribution for the software FramePilot redistributes — the
  Electron runtime, the npm packages inside it, the frozen Python engine, and the bundled ffmpeg
  and ffprobe — as those licenses require. (ADR 0205)
- **FramePilot tells you when a new version is out.** When it starts, the desktop app checks
  for a newer release and offers to open its download page. Before, it checked silently and
  never said anything. Releases are published to a public GitHub releases page, with install
  notes for the one-time macOS and Windows first-launch prompt and SHA-256 checksums for every
  installer. (ADR 0204)
- **Use Codex models with your ChatGPT login.** On desktop, choose **Continue with ChatGPT** in
  Settings → AI to connect the account that has access to Codex models. FramePilot stores the
  login encrypted on the device, loads that account's available models into the selector, and
  returns model tool requests to its existing validation flow. The default is **GPT-6 Luna**;
  you can refresh the list and choose **Automatic**, **Low**, **Medium**, or **High** reasoning.
  Claude Code login gets the same account-backed model and reasoning controls. No OpenAI API key
  is needed; model access and usage limits come from your ChatGPT account.
  (ADR 0203)
- **The assistant chooses type, motion and looks for the piece instead of by habit.** Every
  bundled font now says what it is like and what it suits (and which fonts pair with it), and
  every text style says what it is for, so when the assistant browses the text styles it can
  match a sports promo, a wedding or a quiet documentary to a face that fits rather than setting
  every title in the same one. Its guidance now asks it to read the tone of the brief and the
  footage, choose type, motion, grade and transitions that fit, and say what it chose and why.
  An open brief is treated as room to make bold choices, and a brief that asks for transitions or
  effects gets them. (ADR 0202)
- **Music can duck under several tracks at once.** A bed can now dip whenever any of several
  tracks plays: the voice-over and every sound-effects lane, for example. In the Audio inspector,
  **Duck under** has a checkbox for each track. Where two of those tracks play at the same time,
  the music dips once and is not pushed down twice as far. Asking the assistant to "duck the music
  under the effects" now works when the effects are spread over several tracks; before, it
  refused. Older projects open with the same ducking they had. The project format moves to
  version 26, so an older FramePilot will ask to be updated before it opens a newer project.
  (ADR 0021)
- **Import no longer copies your footage.** Like Premiere and Resolve, the bin now links each
  file where it already is, so a drop of large camera files no longer waits on copying every one
  of them into the project, and the projects folder no longer holds a second copy of your media.
  Files on an SD card or a disk image are still copied, because the card gets ejected. If a file
  moves, is renamed, or its drive is unplugged, its clip shows **Offline** and nothing in the edit
  is lost. **Relink…** finds it again: the chosen file must be the same clip (same length), and
  every other offline clip in that folder comes back with it. Export names the offline clips
  instead of failing halfway, and the assistant knows which files are offline. (ADR 0201)
- **A big file's card appears straight away.** Waveforms, thumbnails and preview copies are now
  prepared in the background while you keep working. A 1 GB file's card used to take 43 seconds
  and now appears at once. On a Mac, preview copies are made twice as fast, and footage longer
  than 15 minutes gets one too, so long clips no longer play from the heavy original.

- **Remove the background of a photo or a sticker.** The Mask tab's **Remove background** now
  works on a still image as it does on footage: the subject is cut out of the picture once and the
  cut-out holds for as long as the photo is on screen, on the monitor and in the export. It is one
  frame of work, so it takes seconds, and trimming or splitting the photo never makes it stale.
  The assistant can do it too. Tracking still needs footage, since a photo has no motion to follow.
- **A home screen that shows your work.** The project you opened last sits at the top with a
  **Continue editing** button; press Enter to pick up where you left off. Your other projects
  are grouped by when you last worked on them (this week, this month, earlier), each shown as
  a poster in its own frame shape, so a vertical short and a widescreen cut look different at a
  glance, with the aspect ratio, frame rate and date beneath. Search with `/`, start a project
  with ⌘N, open a file with ⌘O, move between projects with the arrow keys, and show any project
  in Finder from its card.
- **The assistant talks like an editor, not like its tools.** Its messages, the "Skipped" card
  and every notice now name a clip by its file, its words or what it shows, and say what was
  attempted and why it did not happen. Tool names, internal ids and parameter names no longer
  appear in anything you read. The Skipped card is still there; it now reads, for example,
  "Restyling the text on “NEPAL”: it already looks that way, so nothing changed"
  ([ADR 0200](docs/adr/0200-editor-voice-and-one-agent-contract.md)).
- **Editing guidance rewritten from professional practice.** The assistant's 23 craft
  playbooks now carry concrete defaults (pause lengths, caption line limits and reading speed,
  safe areas, loudness targets, punch-in and b-roll ranges), and there are two new ones:
  cutting a short from a long recording, and editing screen recordings and product demos.
- **Lighter prompts.** The instructions and tool list sent with every step are smaller, so
  runs cost less and leave more room for your footage.
- **Multi-font text styles (lockups).** A text overlay can now set each of its lines in its own
  font, size, colour and background. Examples:
  - a small spaced-out label over a big headline;
  - a handwritten word laid over bold capitals;
  - a name over a smaller job title;
  - a big number over its label.

  The Text panel has a new **Combos** section of 9 of these, researched from how title
  designers and editors build titles. The panel also has 5 more lockups across its other
  sections, and 9 plain styles are rebuilt as lockups: Name tag, News bar, Big number,
  Testimonial, Cinematic and others. Press Shift+Enter to start a new line. The preview and the
  export stack the lines the same way, and the assistant knows which styles need one line per
  part ([ADR 0197](docs/adr/0197-text-overlay-lockups.md)).
- **Text style tiles are shown over photographs,** one per section, instead of a flat grey
  background, so you can see how a style reads over a real picture.
- **The self-check notices text overlays drawn on top of each other.** When two titles are on
  screen at the same time and their letters overlap, for example a small date set across the
  last line of a closing title, the review now warns. It names both overlays, what they say and
  when they overlap, and suggests a fix: move one up or down, shorten one, or put both on one
  overlay. Before, the review passed such an edit with "All checks passed". A subtitle set close
  under a title, but clear of its letters, is not flagged.
- **The assistant can measure loudness.** Ask for "-14 LUFS, true peak at most -1 dBTP" and it
  measures the mix, or only the dialogue, music or effects tracks you labelled. It reports
  integrated loudness, loudness range, true peak and sample peak, how far each is from your
  target, and the change that closes the gap. Before, it said it could not measure loudness and
  left the target unconfirmed. It measures the timeline; a Loudness preset chosen in the Export
  dialog still applies on top.
- **The assistant builds picture-in-picture, split screens and blurred-fill backgrounds.** Ask
  for a 16:9 shot in a vertical video "without cropping the subject" and it can fit the whole
  shot over a blurred copy of itself, with no upscaling, instead of zooming past what the source
  can take. It can also lay a smaller shot over your footage or put three shots in a split
  screen. Each look is ordinary layers you can select, move and undo, and the monitor shows it
  exactly as it exports. Before, the assistant refused these with "the preview can only show one
  picture layer", a limit the monitor no longer has.
- **The assistant can keep a moving subject in a vertical frame.** On desktop, once a subject
  has a tracked mask ("track the runner"), the assistant can reframe a 16:9 shot for 9:16 so
  the window follows them smoothly. It writes ordinary position and zoom keyframes, so you can
  undo or adjust them in one step. Run it again after re-tracking. Before, it could only pan
  between two spots it had guessed.
- **The assistant sets a brief's exact typography on text.** "+250 tracking", "leading 0.9",
  italic, "shadow, no outline": each can now be set on its own on a text overlay, over a designed
  style. Before, the assistant had to pick the nearest style. Italic works in the families that
  ship one; for any other family the assistant is told to pick one of those.
- **The assistant can look at all your clips before it cuts.** It can now see up to 12 source
  clips in one look: a numbered contact sheet, each clip uncropped as it was shot, labelled with
  its file name and the moment shown. Before, it saw one clip per look. Told to "look at every
  clip before cutting" on a 20-clip trip, it looked at 3 and centre-cropped the rest blind. A
  12-clip sheet takes about 5-7 s on the desktop.
- **The assistant finishes what your request asks for.** On a request with several parts, the
  assistant writes a plan in your request's own terms (its sections, its shot list, the
  treatments you named) and shows it as the checklist. It keeps working while anything on that
  list is open. Before, it could stop after the first batch with "Not done yet: colour, speed,
  transitions…" and call the run finished. If it cannot do an item, it marks it blocked and says
  why. If it stops making progress, the run ends and says which items were not done. Skills now
  guide how a part is done well; they no longer replace your brief.
- **One bounding box for everything on the monitor.** Select a clip, a still, a sticker, a shape
  or a text overlay and it gets the same box: a thin blue frame with eight handles and a rotation
  lollipop. Drag inside to move it (a short dead zone keeps a click a click; Shift locks the axis,
  Alt turns snapping off). Drag a corner or an edge to resize it: the proportions hold unless you
  hold Shift, which stretches it freely, and Alt resizes about the centre. It never turns inside
  out. Drag the lollipop, or just outside a corner, to rotate it (Shift steps 15°). Cursors turn
  with the box, a readout shows the size or angle, and the arrow keys nudge, scale and rotate.
  The box works at any monitor zoom, and its handles stay crisp and reachable past the frame's
  edge. On a text overlay, a corner scales the words, a side changes the wrap width, and a
  double-click types into it. Every drag is one undo step, and the monitor shows the real
  picture live while you drag. See ADR 0195 and `docs/guides/monitor-bounding-box.md`.
- **Frosted-glass text overlays.** A text overlay's background can now blur the video behind it,
  like the frosted caption boxes. The Inspector's **Frost** row sets it, and the frosted styles in
  the Text panel use it. The export and both monitors draw it the same way, through the overlay's
  own position, size, rotation and transitions.
- **Clips can be stretched.** A picture, sticker, text overlay or shape can now be squashed or
  stretched freely, not only zoomed: the new `scaleX`/`scaleY` keyframes multiply the uniform
  `scale` per axis (1 = unstretched), about the layer's centre and before its rotation. The export
  and both monitors draw it identically, so the bounding box's Shift-drag resize is what you get in
  the file. Projects without a stretch render exactly as before.
- **A redesigned Text panel, with Styles and Fonts.** Add a heading, subheading or body text in
  one click, or choose from 60 ready-made overlay styles in eight categories (Basic, Headlines, Lower
  thirds, Callouts, Social, Quotes, Script, Retro & fun). Each style is drawn in its real font.
  Click to add it at the playhead (the new text overlay is selected), drag it onto a lane, or, with a
  text overlay selected, press **Apply** to restyle it without moving it. Search finds styles by name,
  category or font, and a Recent row keeps the styles you last used. The **Fonts** tab lists every
  caption font: click one to set the selected text overlay in it, or to add a heading in it. See
  `docs/guides/text-overlays.md` and ADR 0194.
- **Text overlays take the caption typography.** A text overlay now has the same 92 bundled fonts as captions,
  plus case, italic, letter spacing, line height, see-through letters, outline, shadow and a
  rounded background. The export and the desktop monitor draw it with the caption renderer itself,
  so the text overlay and the captions beside it match.
- **The assistant can use the text overlay styles and fonts.** Ask for "a lower third with her
  name" or "a bold hook at the top" and the assistant can pick one of the designed styles, in
  its real font and look, and change just the colour, size or position you asked for. It can
  also set any bundled font and weight. Text that would run off the frame is fitted to it.
  The assistant's messages and tools call them text overlays: a title, a description, a label
  or anything else you put on screen.
- **The home screen lists every project in your FramePilot Projects folder,** not only the last
  ten you opened. Recently opened projects come first, then the rest by when they last changed,
  10 at a time with a **Load more** button. Projects you copied into the folder show up too.
- **Dev tooling: the headless agent-run harness can use the installed Capability Packs.**
  `agent-run.ts --packs-from <store>` APFS-clones the app's pack store into the run's own
  state, so masking, background removal (the Fast engine), subject detection and the local
  visual packs answer as they do in the desktop app, without touching the running app's store.
  Without the flag the run still sees an empty store.

### Changed

- **The repository root holds only the files people expect there.** Twelve working documents —
  two agent mission prompts, four finished-session records, the PRD, the design system, and
  three testing and baseline logs — moved under `docs/`, into `prompts/`, `history/`, `guides/`
  and `quality/`. Their filenames did not change, so the roughly 180 source comments that cite
  them (`TRACKING.md §W1` and the like) still name the right file, and `docs/README.md` now
  indexes both new sections. Nothing in code, CI, or configuration read any of these paths.
- **A clearer Jobs tab.** The tab now shows how many jobs are running or waiting, so a long
  background removal stays in sight while you work in AI or Inspector, and a screen reader hears
  when one finishes or fails. Live jobs are listed above finished ones, each with a coloured
  status dot, and a failed job's reason is easy to read. **Cancel** now asks before stopping a
  job, because cancelling throws away everything it has computed; **Pause** keeps that work and
  is still one click. With nothing running, the tab explains what appears there and has a button
  to open the Inspector, where background removal starts.
- **The assistant's questions stay in view, and your answers read as answers.** When the
  assistant asks you something, the question now sits just above the message box until you
  answer, instead of scrolling away in the activity list. If it asks several at once, you step
  through them one at a time without losing anything you have typed. Once answered, the row
  reads "You answered: …" and opens to the question with your answer beneath it. You no longer
  see the raw data behind the exchange.
- **The assistant decides how to finish its own work.** It used to be overruled by built-in
  rules: tools were withheld once it had made its first edit, a finished reply was re-opened
  with "The request is not met yet — continuing", a second hidden pass edited behind it, and a
  run that disagreed with an automatic check ended with "the run could not finish" even though
  its edits were on the timeline. Now it keeps every tool it has loaded for the whole run, sees
  what the checks find after every edit, and decides what to fix. A run that made its edits
  completes, and the checks' findings are reported with it. A run only continues past a
  finished reply when the assistant's own plan still has open items, or when a review of its
  last edit found something it has not seen
  ([ADR 0199](docs/adr/0199-the-model-decides-the-harness-informs.md)).
- **The assistant thinks equally hard on every step.** It used to drop to low effort once it
  started editing, including the steps where it picks which shot goes where.
- **"Search what is on screen" searches the picture only.** It used to also match what the
  footage says, so narrated footage answered from its words. Use the transcript to find speech.


### Fixed

- **The website builds and deploys when a configuration variable has not been set yet.** An
  unset repository variable reaches the build as an empty value rather than a missing one, which
  defeated the fallback for the site's own address: the static export failed outright, and the
  post-payment return link would have come out relative, sending a paying customer nowhere. An
  empty or blank value now falls back exactly as an absent one does.

- **An installed copy can install add-ons.** FramePilot looked for the add-on catalogue in your
  computer's environment, which a downloaded app never has, so optional extras could not be
  installed at all. A release now carries the catalogue address in the app itself. (ADR 0205)

- **Installed copies check your license.** A downloaded FramePilot looked for its license settings
  in your computer's environment, found none, and ran without asking for a key. It now carries
  them in the app itself, and a development-only switch that skipped the check no longer works
  in an installed copy. (ADR 0204)

- **The assistant is told what it got wrong when a text shadow is refused.** A text restyle
  with a mis-shaped shadow was turned down with a bare "Invalid input", whatever the mistake
  (an extra or missing setting, an offset out of range, a word like "soft", or the shadow
  written as text instead of settings), so one run retried the same restyle sixteen times
  before it stumbled on a shape that worked. The refusal now spells out the shadow it takes
  (colour, blur 0–3 em, offsets within half an em, or "none") and points at the part that
  was wrong. Any other either/or setting a tool refuses now says what arrived as well.
- **The assistant can darken, brighten or desaturate part of a shot that already has a look.**
  Asking for, say, a darkened bottom edge on a graded clip used to be refused ("only one grade
  per clip is rendered"), which stopped being true once every grade on a clip was drawn. The
  masked grade is now added beside the existing one under its own id and shows in both the
  preview and the export; the preview also now applies each mask to the right grade when a clip
  has more than one. A colour match on such a clip no longer cancels the masked grade across the
  whole picture.
- **Headless agent runs keep a project's background removals.** The agent-run harness now clones
  the matte artifacts a project's masks reference (`mattes/<key>/`, its monitor tier and the host's
  record) into the run's scratch root, so a follow-up run no longer hits `matte_missing` and pays
  for the cut-out again.
- **Matching colour on a shot that already has a grade no longer stacks a second full correction
  on it.** When the assistant matched shots using the footage's import-time measurements, it wrote
  the whole correction beside any grade the shot already had, and both were drawn: on a sports
  spot that turned a 3.5-second stretch and the final shot pure black in the export. The new
  correction now allows for the grades already on the shot, so together they land where the match
  asked, and those earlier grades are kept rather than removed.
- **An export with a loudness preset no longer fails its own length check or changes the audio
  sample rate.** The loudness pass works at a very high internal sample rate and left a small
  timing gap behind, so the finished file came back a tenth of a second longer than the timeline,
  at 96 kHz, and the export threw it away. The pass now restores the export's own sample rate and
  timing before the limiter, so a 37.5 s timeline exports at 37.5 s.
- **A mastered export keeps its preset's audio quality, and the limiter ceiling holds in the
  file.** Any export with a loudness preset, limiter, EQ, compression or de-noise re-encodes its
  audio in a second pass, and that pass dropped the preset's audio bitrate: a 1080p export (256
  kbps) shipped 128 kbps audio, and at that rate the encoder let peaks through 1.1 dB above the
  limiter's ceiling. The pass now encodes at the preset's bitrate, and the ceiling is met in the
  delivered file.
- **The limiter no longer pushes a loudness preset louder than it asked for.** Turning on the
  limiter alongside a loudness preset raised the finished audio back up (a -14 LUFS export
  measured -13.6) and ate the headroom the preset leaves below full scale. The limiter now only
  catches peaks, at the preset's own peak ceiling, and no longer delays the sound against the
  picture by 5 ms.
- **The assistant is told which clip or track it named wrongly.** When the assistant compressed,
  graded or animated clips by name and one of them did not exist, it heard only that "one or
  more" were missing, could not tell which, and gave up on the edit. It now hears the exact names
  that are wrong, so it can correct them and carry on.
- **A second effect of the same kind, starting at the same moment, applies.** Asking the
  assistant for an effect that was already on the timeline from the same start time, for example a
  shorter Edge Fall from 0s over an existing one, was refused with an internal "id already exists"
  error the assistant could not fix. The new effect now gets its own id and lands next to the
  first.
- **Every colour grade on a clip now shows.** A clip graded more than once (by the assistant
  correcting its own grade, or by the Inspector after the assistant) showed only the first grade
  in the preview and the export, and dropped the rest without a word. All of them now apply, in
  order. Clips that already carry more than one grade will look the way they were graded.
- **A title card on black exports.** Ending on white type over black, such as a "JUST DO IT."
  card, stopped the export with "The export ends on black", because the type covers only about
  1% of the frame. A stretch the timeline leaves without footage now counts as the edit.
- **A clip TwelveLabs could not index says why.** Instead of "TwelveLabs failed to index this
  asset", the reason TwelveLabs gives is shown, for example "We couldn't access the uploaded
  file. Please try re-uploading."
- **Music bounced from Logic Pro exports.** A WAV that carries one chapter marker, which every
  Logic Pro bounce does, stopped the export with "The video encoder failed", and the assistant
  could not review the edit either. Such files now open like any other.
- **Title colours look the same in the export as you asked for.** A see-through box or shadow
  the assistant wrote as `rgba(…)` was drawn as a solid white box, with the words lost inside
  it. The assistant now sets every title colour in the form the export draws.
- **One clip that fails to upload no longer stops indexing the rest.** On a TwelveLabs project,
  a single upload that timed out ended indexing for every clip after it, and the next attempt
  uploaded the same file again. The other clips now carry on, the failed one is retried, and an
  upload TwelveLabs already holds is not sent twice.
- **The assistant now knows what each shot shows on a TwelveLabs project.** With a TwelveLabs
  key set, footage was never described shot by shot: every shot carried only the chapter summary
  it fell inside, the describer chosen in Settings never ran, and Settings still reported the
  footage as described. Shot-by-shot descriptions and local labels now run beside TwelveLabs,
  the coverage line counts only real shot descriptions, and the assistant's briefing says how
  much of the footage is described so it looks at frames where the ledger is thin. (ADR 0070
  amendment)
- **Loading a kind of tool now names the editing notes that go with it.** The assistant loaded
  one playbook in a seven-minute, seven-turn edit and never the one on choosing shots; the
  reply to loading footage or caption tools now lists the playbooks for that work.
- A preview proxy whose transcode hit its time limit was left half-written and then reused for
  that clip every time it was imported, so the clip previewed black. Proxies are now written
  aside and only put in place when finished.
- **Relink media…** on a clip pointed it at a file outside the projects folder, which the monitor
  and the export could not read, so the relinked clip previewed black and failed to export. The
  chosen file is now linked into the project.
- A new card's fallback thumbnail, and the assistant's crop previews, failed with "Tainted
  canvases may not be exported" and never finished; they now load.
- **The assistant sees a project shape you change while it works.** When a run asked you to
  switch the project from 9:16 to 16:9 and you did, it kept reading the old 1080×1920 frame and
  asked again. It now picks up the new frame size and frame rate on its next step, says so, and
  stops relying on anything it read about the old frame.
- **The assistant calls a track what the timeline calls it** — V1, A2, T1 — instead of
  "Video 1" or "Overlay 2".
- **Changing a clip's volume no longer removes its fades or ducking** when the assistant sets
  a level after the mix is built.
- **A second colour match on a shot now builds on the first** instead of replacing it, so
  re-matching an already-graded shot moves it closer rather than further away.
- **Long footage gets indexed.** Importing an interview or event recording of most of an hour
  used to leave it with no shot list and nothing searchable: the measurement step gave up after a
  minute, and the upload to the visual index was cut off after five. Long files are now measured
  and indexed in steps, whatever their length or your connection speed.
- **"Search what is on screen" works with TwelveLabs again.** Every search failed with an error
  after it was made to look at the picture only; it returns results again.
- **An interview under B-roll is not reported as unused footage.** Covering a jump cut with B-roll
  hides the interview's picture on purpose while its words play; the check used to suggest removing
  that clip, which would cut the line.
- **The footage overview works on long recordings.** Asking for the chapter map of footage most of
  an hour long used to fail after two minutes. It now comes back as soon as it is ready; until then
  the assistant is told it is still being prepared and carries on with its other work.
- **The edit checks no longer flag things that are fine in a film with music.** A music bed fading
  in was reported as an audio jump when the jump was a voice starting in another clip, and the
  music and crowd sound at the end of a film were reported as dead air because nobody was talking.
  Both now measure the sound you actually hear.
- **Word timings are where the words are.** With the local transcriber, a word next to a long
  stretch of noise or silence could be timed as lasting 20 seconds or more, so cuts and captions
  aimed at it landed in the wrong place. Words are now timed from where they are spoken.
  Transcribing takes about twice as long as before.
- **"Claude (existing login)" no longer sends your Claude Code setup to the model.** Each request
  used to carry your personal Claude Code instructions, make a second hidden request to name a
  session, and save itself in your Claude Code history. It now sends only FramePilot's prompt,
  which uses noticeably fewer tokens per step.
- **A run that could not do anything says so.** If the assistant's last attempt failed (a media
  engine that did not answer, a request in a shape no tool accepts) and it then stopped, the run
  is reported as failed instead of finished.
- **Captions and word timings follow what you hear.** Speech on a muted track, or on a clip you
  muted, is no longer captioned, read back as narration, or used to judge where a cut falls.
  Before, footage muted under a separate voiceover had its own soundtrack captioned, and those
  captions moved with the shots when you reordered them.
- **A long edit no longer stops halfway.** A rebuild with more than 200 clips used to be refused
  outright and end the run. Now the assistant is told to send it in batches, and each clip's
  automatic crop no longer counts as a second change.
- **Restyling captions is no longer limited to five times a run.**
- **Tool calls the assistant sends in a slightly different format are understood.** A list sent
  as text is read as the list, so loading tools and updating the plan no longer fail on it.
- **Long runs no longer bloat their history.** Each edit is recorded once per kind of change
  instead of once per operation, so a caption pass of a thousand changes no longer makes the
  run's log and the conversation file grow by megabytes.
- **The media list says whether a video has sound,** so a "video only" file that really
  carries narration can be noticed.
- **A run is never stopped by its own log.** A long run could end with "exceeded the
  67108864-character durable log limit" in the middle of an edit, and keep working in the
  background with nothing listening. Now the oldest kind of detail (live text and reasoning
  updates) stops being recorded first and the run carries on. If a run's progress really
  cannot be recorded, it stops cleanly and says that the edits already on the timeline are
  kept.
- **The plan stops spinning when a run ends.** After you stopped or cancelled a run, or it
  failed, an unfinished plan step kept its spinner. Unfinished steps now show "Not done" the
  moment the run ends, however it ended.
- **Long conversations open fast.** The sidebar shows the latest turns first, with "Show
  earlier messages" to load more, and a caption pass that made hundreds of changes shows one
  row per kind of change ("Deleted range ×346") that you can expand. A conversation that had
  grown to 70 MB is rewritten much smaller the next time it is saved.

- **Hindi and other Devanagari captions keep their vowel signs.** Keyword emphasis and "keep these
  words together" used to drop the vowel signs, so "लूफी" was stored as
  "लूफ" and "की", "का" and "के" counted as one word. Highlighted words now match the words that
  were said, the same way in the preview and the export. The danda (।) now ends a sentence, so a
  caption no longer runs from one Hindi sentence into the next. Keywords saved with the old,
  shortened spelling no longer match; run the emphasis again to replace them.
- **Automatic captions are never too short to read.** A cue at the very end of a shot, or a shot
  with only a word or two of speech, could be shown for a couple of frames. The last cue of a
  shot now joins the one before it, and a shot too short for a cue of its own holds its words a
  few frames into the next shot or shares the next cue. The caption check now names a fix that
  works.
- **The assistant says when the speech in a project is muted.** If every clip that carries the
  transcript is muted, captioning and the transcript tool now say which file's speech nobody
  hears and which audible file has no transcript, instead of reporting that no speech survived.
- **The assistant is told when a font cannot draw the caption's language.** Each bundled font now
  lists the writing systems it supports (Latin, Cyrillic, Devanagari, Arabic and others). When a
  caption or title font has no letters for its words, for example a Latin-only accent font over
  Hindi, the assistant gets a warning that names the fonts that do. Before, those words came out
  as empty boxes in the export with no explanation.
- **Audio files now transcribe with TwelveLabs.** A voiceover or music file (MP3, WAV, M4A)
  always failed with "TwelveLabs API error (HTTP 404) (resource_not_exists)", because TwelveLabs
  indexes only video. FramePilot now puts the audio under a plain black picture before it
  uploads. The copy is made in a temporary folder and deleted after the upload, never next to
  your footage. Your file is not changed.
- **Local transcription no longer stops after 60 seconds.** Any clip longer than about a minute
  and a half failed with "Timed out after 60.0s". The time allowed now grows with the length of
  the audio. A 7-minute voiceover takes 3 to 4½ minutes on an M-series Mac.
- **Local transcription of Hindi and other non-Latin speech no longer fails at the end.** After
  recognising the whole file it could stop with "UnicodeDecodeError", because the speech
  recogniser sometimes splits one letter across two pieces. FramePilot now joins the pieces back
  into the letter. A broken piece with nothing to join is left out, and the rest of the
  transcript is kept.
- **Camera files over 200 MB now index with TwelveLabs.** They used to upload in full, be
  refused as too large, and then upload again on the next try. Video up to 10 GB now uploads in
  parts. A file TwelveLabs can't take (over 10 GB, say, or too long) is reported once in plain
  words, such as "ro.mp4 is 12.3 GB; TwelveLabs accepts files up to 10 GB", and is not uploaded
  again. The other clips in the project still index. The footage understanding panel now shows
  which clip could not be read and why, instead of saying the footage was not read yet.
- **Switching TwelveLabs keys no longer leaves a project stuck on "invalid key".** A project
  whose saved TwelveLabs index belonged to the previous account now moves to an index of the new
  one, and footage already uploaded is attached to it rather than uploaded again.
- **Clicking away from a selected object on the monitor deselects it.** When nothing but text
  or shapes sat under the playhead (a title over black, say), or you clicked the dark area around
  the frame, the bounding box stayed up. Dragging a handle past the edge of the box still keeps
  the selection.
- **A new line typed on the monitor is kept.** Shift+Enter while typing into a text overlay used
  to be dropped when you finished typing. Editing a text overlay's words from the Text panel's
  list also kept only its first line.
- **The playhead stays at the top of the timeline.** With more tracks than fit, scrolling down
  took the ruler and the playhead's handle off screen with the tracks. Both now stay pinned at the
  top while the tracks scroll under them. The timeline also no longer draws a focus box around the
  playhead handle or whatever you clicked last.
- **Export shows its progress on the Export button, and Done starts fresh.** If you close the
  export panel during a render, the Export button now shows how far it has got ("Exporting 42%",
  with a bar filling the button). It says "Exported" when the render finishes and "Export failed"
  if it doesn't. When a render finishes, the panel shows "Export complete" with the file name and
  the folder it was saved to. Pressing Done, or closing the panel, returns it to the export
  settings; the file stays under Recent exports with its own Reveal button. The panel is also
  tidier: Recent exports sits inside the panel with its padding and no longer overlaps Credits,
  each export's name and details fit on their own lines, and every section heading matches.
- **The AI panel keeps up with the latest message.** During a run, the panel sometimes stopped
  following the conversation and stayed on an older message until you pressed "Jump to latest".
  Moves you didn't make, such as a message changing size as it loaded, were taken as you scrolling
  up. Now only your own scrolling (wheel, trackpad, keys, the scrollbar) stops the panel following,
  and scrolling back to the bottom starts it again. Following is also instant instead of animated,
  so it no longer trails behind a reply as it streams in.
- **Short clips stay separate when you zoom out.** A run of short back-to-back clips, such as
  word-by-word captions, merged into one long block when the timeline was zoomed out or narrow.
  Every clip was drawn at least 13 pixels wide, so short clips overlapped and hid the cut lines
  between them. The block also ran past where the clips actually end. Clips are now drawn at their
  true length at every zoom, and every cut keeps its line.
- **Fullscreen preview looks and works like a video player.** The fullscreen button sits in the
  top bar, which fullscreen hides, so nothing on screen said how to leave. Now the picture fills
  the screen on black, without the editor's frame border and padding, and a selected clip's
  bounding box is hidden. The exit button sits at the end of the playback controls, next to the
  volume. A "Press Esc to exit full screen" note shows for a moment on entry, and tooltips now
  show in fullscreen. In the desktop app, Esc with a clip selected used to deselect the clip and
  leave the window stuck fullscreen and blank. Esc now always leaves fullscreen and keeps your
  selection.
- **The assistant's plan no longer drops items when it updates part of it.** When the assistant
  updated its plan with only the items it had just worked on, every other item disappeared,
  including ones it had marked blocked. The run then ended and its "Not done" list left them
  out. Items it leaves out of an update are now kept as they were, and it is told which ones
  were kept. Open items keep the run going and blocked items stay in the "Not done" list. A
  plan item's note can now be 480 characters instead of 240, so describing a finished review
  pass no longer costs the assistant a turn.
- **A shot placed over footage on the same track now goes on a layer in front.** When the
  assistant put a shot on a track that already had footage at that moment (for example, the
  panels of a split screen), the edit was refused as an overlap. The shot now goes on a layer in
  front of the footage, as it already did when the footage was on another track. A shot that
  only touches its neighbour stays on the track.
- **The assistant no longer loses a turn to an argument written as text.** When it sent a structured
  setting (a reframe's start and end point) as its JSON text rather than as the object, the tool refused
  it and the assistant had to send it again. The text is now read as the object it spells; anything
  else still gets the same refusal as before.
- **Short sound effects no longer break loudness checks, and clips no longer run past the end of
  their media.** A sound under about 1.4 seconds (a whoosh, a hit) made the assistant's loudness
  measurement fail with an engine error. On very short sounds the export could fail the same
  way. Longer short sounds could be measured from the wrong samples. The audio reader now
  handles any sound length. A clip whose source runs a little past the end of its file plays
  silence there and holds the last video frame, where the export used to show what was
  underneath. Placing a sound whose length is not a whole number of frames now ends the clip
  on the last whole frame inside the file, instead of one frame past it. An edit that would
  play more than a frame beyond the end of its audio or video, for example a fast speed change
  or a trim, is refused with the file's length and how to fix it. Projects that already hold
  such a clip can still be edited.
- **Shapes and other graphics no longer land where they break a neighbour's animation.** A new
  shape could be put on a graphics lane ending exactly where a title with an In animation began.
  That turns the title's entrance into a cut, so the whole edit was refused. Every placement now
  checks the lane's transitions with the new clip in place and uses another lane, or opens one,
  when it would break one. When the assistant names a lane for a shape that does not exist, is
  not a graphics lane, or is locked, it is told why instead of the shape landing somewhere else.
- **The assistant tries the tools it has not opened before giving up on part of a request.** It
  could mark an item on its plan as impossible ("no sound effects in the bin") and stop, without
  ever opening the tools that do it (the sound-effect library). When it now stops with items it
  gave up on and tool groups it never opened, it gets one more turn that names those groups and
  what each does: open one and try, or confirm the item cannot be done. It also lists each
  treatment a section names as its own plan item, so one it cannot do no longer hides the rest.
- **Blurred-fill backgrounds work on a shot that was already panned.** In a vertical video, the
  assistant fits a wide shot whole over a blurred copy of itself. On a shot it had panned across,
  adding the fitted copy was refused as "a second copy that cannot be seen", and the assistant gave
  the look up. The copy now goes in front of the panned one, even when the assistant names the
  same track. When a copy really would be hidden, the assistant is told how to build the look
  instead.
- **A clip's blur can be taken off.** The assistant was told a blur of 0 turns a blur off, then
  refused when it tried, and left a barely-there blur on the shot. A blur of 0 is now accepted and
  draws nothing.
- **Transitions between reframed shots no longer flash black bars.** When a wide shot was
  zoomed or panned to fill a vertical frame, the shot on the other side of a transition was drawn
  at its original, unzoomed size while the transition played. For the length of a dissolve, luma
  fade, whip pan or light leak, black bars showed above and below it, in the export and on the
  monitor alike. Both sides of a transition now keep their own framing, holding the zoom and pan
  they had at the cut. Every frame outside a transition is exactly as it was.
- **Exports and the assistant's checks do much less wasted work, so the laptop stays cooler.**
  The engine opened every video twice, and each opening decoded a frame on every processor core
  and threw it away. Assembling a picture also computed frames nobody looked at, such as a
  transition's blur. On a 65-clip travel reel, the checks the assistant runs after an edit (six
  colour measurements and eight looks) now take 17 seconds instead of 37 and a third of the
  processor time. One look takes under a second. Preparing an export takes about 5 seconds
  instead of 33, and a short export finishes about an eighth faster. A project with a blend
  mode (screen, multiply and so on) no longer makes every look assemble the whole timeline: a
  look took about 43 seconds and now takes under one. Pictures, measurements and exports are
  exactly the same as before.
- **The assistant acts on its self-check's advice before it finishes.** When the final check
  finds something worth a second look, such as the same shot cut to itself, the assistant now
  hears it while it can still act. It gets one more turn to fix it, or to leave it and say why if
  it was intended. Before, that advice arrived after the assistant's last reply, where nothing
  could act on it. Leaving advice in place does not mark the run as failed. The jump-cut advice
  now names both clips and where each reads from the source, and it gives a different fix for a
  skip nobody meant (such as a speed ramp that stops short) than for a deliberate cut.
- **The assistant's checks no longer grind your computer once a clip uses a track matte.** When
  one clip was cut by another layer (a shape or a title used as its matte), every look the
  assistant took at a frame, and every colour measurement, opened every clip in the timeline. On
  a 65-clip travel reel one look took about 40 seconds, five of six colour measurements ran out
  of time, and the laptop ran hot. Each look now opens only the clips on screen at that moment:
  about 2 seconds for a look and 5 to 8 seconds for a measurement. Measurements asked for
  together no longer run out of time waiting for each other. The same checks use about a seventh
  of the processor time, and the pictures and numbers they return are exactly the same.
- **An old answer no longer overrides a new brief.** An answer you gave the assistant once ("imitate
  it in the default face") was stored with the assistant's question, which described what the
  tools could do that day, and a note to follow it on every later turn. A later brief naming
  Playfair and Inter still came out in the default face. A remembered answer now settles only
  the question it answered; a new request that asks for something else wins.
- **The assistant looks for each sound you name.** It said the library had no door, keys or
  footsteps sounds without ever searching for them. It now searches each named sound before
  saying there is no match.
- **The assistant no longer blocks layered looks on a preview limit that is gone.** A run
  refused a brief's split screen, its title behind a ridge and its mask reveal, and reported
  that its shots broke the 115% scale limit "because the preview can't composite" a blurred
  fill. The monitor composites every layer in every build, so the refusal and the reason are
  both gone. The assistant still refuses to place a full-frame shot that would hide another
  cutaway completely, and stock it downloads straight onto the timeline is still placed as a
  full-frame cutaway.
- **The assistant can open a shot through a growing shape.** Asked for a "shape-mask opener"
  (the hook revealed through an expanding rounded rectangle), it told you no tool could animate a
  mask. It now builds it: a rounded rectangle that grows, used as the clip's mask.
- **Text placed near the edge stays on screen.** A left-aligned label the assistant placed
  near the left edge without a set width could lose its first letters off the frame ("AMP"
  for "CAMP"). The assistant now keeps the text's box inside the frame even when it uses the
  default width.
- **Spaced-out titles keep the space between their words in the export.** A title or caption
  with wide letter spacing ("THE CLIMB" at 0.25 em) exported with its words run together
  ("THECLIMB"), because the export spread out the letters inside each word but not the gap
  between words. The export now spaces text the way the editor shows it: the gap between
  words widens along with the letters, and the title's box and centring match the editor's.
  The assistant's title sizing measures the same widths.
- **Titles and shapes can be used as a track matte.** Video inside text, and a shape that
  grows to reveal a clip, were refused with "reads a track that holds no picture" whenever the
  title or shape sat on an overlay track, which is where the assistant and the Add panel put
  them. A text overlay or shape on an overlay track now works as a track matte in the editor,
  the monitor and the export, and the Mask tab's track matte picker lists them. Audio and
  caption tracks are still refused, with a message that says what can be used instead. The
  assistant is also told that a growing rounded rectangle opens a clip through a growing window.
- **A track matte now grows with its source in the export.** A video or photo used as a track
  matte that grows (or stretches) now opens the clip through a growing window, as the monitor
  already showed. Before, the exported window kept its first size while it moved, so a window
  growing from the centre slid up and out of the picture partway through. Shapes and text
  overlays used as mattes were not affected.
- **A remembered answer no longer overrides what you ask for now.** If you once told the
  assistant "imitate it in the default face", a later request for text behind a subject or a
  masked opener was being refused on the strength of that old answer. A remembered decision
  now covers only the question it answered; a new request that asks for something else wins.
- **A fast-to-slow speed ramp keeps its clip's length.** A ramp that starts fast and slows down
  after the clip's current end ("builds fast, drops to 50%") was refused as not fitting its slot,
  because the fit assumed the speed stopped changing where the old footage ended. It now follows
  the whole curve, so the clip plays exactly its slot and the cut around it stays put.
- **The assistant's colour tools use the measurements it just took.** In the desktop app,
  matching shots, evening out exposure and applying a look ignored every shot the assistant had
  just measured and said nothing had measured them, so it left those shots ungraded or graded
  them from the imported footage instead of from your timeline. When one of its own grades makes
  an earlier measurement out of date, the assistant now says so and measures again, where before
  it reported that the measurement did not exist. The summary of a grade across several clips cut
  from the same file now says how many clips were graded, not the file name once per clip.
- **The assistant's mixing and grading tools keep working after its own edits in the same step.**
  When one step placed or retimed clips and then used a tool that acts on your selection
  (professional audio, colour, tracking), that tool was refused as "stale" even though your
  selection still pointed at the same clips.
- **Text overlays render the same on every machine.** On systems with the extra text-shaping
  library installed, words were kerned and ligated in the export but not in the preview or the
  size fit, so letter spacing and fitted title sizes drifted by a few pixels.
- **Exported colours now match your footage in every player.** Exports were converted to video
  with an older colour formula (BT.601) and carried no colour labels, so players that assume the
  modern HD formula (BT.709) showed reds, greens and skin tones slightly shifted. Exports now use
  BT.709, the formula camera footage uses, and label the file so players decode it correctly.
- **A blue or red end card no longer fails the export as "ends on black".** The black-frame
  check looked only at brightness as the video formula weighs it, and that formula counts pure
  blue as only 7% bright. It now calls a frame black only when every colour in it is dark, so
  saturated and dark-but-coloured cards pass, while real black, fades to black and black
  screens with small white text are judged as before.
- **"Warmer", "cooler" and colour matching now land the amount they promise.** The assistant's
  colour solver priced white balance with a number that assumed the wrong video range. It
  under-corrected warmth by about 18%, and more on footage with little blue in it. It now works
  that out from the clip's own colour, and it was checked by exporting real clips and measuring
  them. A "warmer" look now adds 94-97% of the asked-for warmth (70-83% before). When a match
  also boosts saturation, it now allows for the extra cast that adds.
- **Tightly spaced text exports as the editor shows it.** Negative letter spacing (the "Heading"
  and "Statement" styles, or below 0 % in the Inspector) was dropped on export and on the
  desktop monitor, so that text came out looser than the browser preview. It now tightens in both.
- **Outlined, letter-spaced captions no longer have stripes through the letters.** In looks such
  as Comic, Punchline and Sticker, each letter's outline was painted over the letter before it in
  the export. Outlines are now drawn first and letters on top, as the preview draws them.
- **Titles placed behind a person are no longer shrunk more than needed.** When the assistant
  measured a subject for a title with several words, it could size the title far smaller than
  the frame allows ("WEEKEND TRIP" at 9 % instead of 13 %). It now sizes it as its title tools do.
- **A slow final check no longer throws the whole check away.** After an edit the assistant looks
  at sample frames of the result. On a long project with many captions that check could run out of
  time, and everything it had already looked at was discarded, so the edits went unchecked. It now
  checks in small pieces, gets more time for bigger projects, and keeps what it finished. If it runs
  out of time it tells you which moments it checked and which it did not.
- **Widely tracked titles stay inside the frame.** When the assistant fitted a title, it ignored
  letter spacing, italic and chip padding. A spaced-out style such as "Tracked caps" could run
  off the frame at a size the fit had accepted. The fit now measures the title as it is drawn.
- **Sticker and shape placement, and loops that fit.** If a loop is too long for its element, the
  assistant is now told how long the clip is, which loops fit it, the slowest period that fits,
  and the longest In and Out. Before, it only heard "pick a faster loop" and kept guessing. A spin
  now works on an element shorter than one turn. Shapes and stickers are kept inside the frame.
  The assistant hears when a sticker sits outside the platform safe area, with the positions that
  would fit. The review no longer flags every positioned shape as outside the safe area. That
  warning came from a units mix-up (#150).
- **The assistant can see when a zoom makes the picture soft.** A punch-in on a panned wide shot
  multiplies the pan's zoom, so a 1080p shot in a vertical video could be enlarged to more than
  twice its own resolution and look soft. After a punch-in or a pan, the assistant now gets the
  magnification: how many screen pixels wide each source pixel is drawn at the zoom's peak. It
  is told plainly when the picture is upscaled, so it can pick a smaller zoom. Nothing is
  refused.
- **The assistant can animate and colour-grade a clip it names.** Professional motion and
  colour used to act only on the clip you had selected or the one under the playhead. An
  assistant working on its own has no selection, so it could not continue a motion or match one
  shot's colour to another. It can now name the clip.
- **A punch-in on a panned shot zooms in on the pan instead of adding black bars.** A slow pan
  on a wide shot in a vertical video fills the frame by zooming in. A punch-in used to replace
  that zoom, so the shot shrank back to a letterboxed fit. The assistant had to remove every pan
  before it could punch in. A punch-in now zooms on top of the clip's existing zoom, the pan
  keeps moving, and undo restores the pan exactly.
- **The assistant fixes what the review of its last edit finds.** The review of the final edit
  used to arrive after the run had ended, so it could only be reported ("came back after the run
  had finished, so nothing was done about it"). When the assistant says it is done, it now waits
  up to a minute for that review ("Checking the edit"), and if it finds something the assistant
  gets one more turn to fix it. A review still running after a minute is reported as before.
- **The assistant sees the picture on a run that starts from an empty timeline.** It read the
  footage measurements only for clips already on the timeline when the run began, so a run that
  started empty had none: it treated every clip it placed as unmeasured and gave up on colour.
  It now reads them for footage it places from the bin.
- **Effect choices and receipts say which effect.** Browsing effects or transitions shows each
  one's look and default length, not just its id. The run summary names each effect layer and its
  time ("Added Golden Leak · 43s–45s") instead of "Add effect layer Effect 1 (×5)".
- **A text overlay keeps its font in the export.** The text overlay Inspector offered Georgia, Impact, Courier
  New, Arial and Verdana, which are not bundled: the export used whatever the machine had, or
  Pillow's default face. Text overlays added from the panel or dropped on the timeline also stored only
  their text, so the export drew them in the default face while the preview showed Inter. Text overlays
  now use bundled fonts, and new text overlays carry their whole look.
- **A text overlay can be added to any project.** A project without an overlay lane (the demo, for
  one) had every Text panel button disabled. A new overlay lane is made on top instead.
- **Editing a text overlay's words in the list keeps its style.** The inline edit deleted the text overlay and
  added a plain one in its place.
- **A turned clip shows turned in the browser preview.** The browser monitor dropped a clip's
  rotation, so a rotated picture sat upright there while the export turned it.

### Fixed

- **A long brief no longer traps the AI on a length nobody asked for.** The target length of the
  finished video used to be pulled out of the request by pattern, and "use only the best 2–4s of
  each shot" was read as "make a 3-second video". The AI then spent the rest of the run being told
  its correct 60-second reel was wrong, stopped to explain itself again and again, and ended with
  an error after doing the work. The length is now read by the AI that routes your message, only
  from words that are really in your request, and every length check says which words it came
  from.
- **Colour measuring no longer stops the run.** A colour measurement's result could end the whole
  run with "The AI run stopped unexpectedly". It is now stored like any other result.
- **A fade to black is not reported as black frames.** The self-review now counts a picture that is
  fading to black as intended, down to the last frame.
- **Checks after each edit are about three times faster**, and the app uses less memory while the AI
  looks at frames.
- **Speed ramps land first time.** A slow-motion ramp written against the clip's length was refused
  because slow motion uses less footage; the part that would never play is now trimmed off.
- **Text stays on screen.** A text overlay's box is always kept inside the frame.
- **Shape masks follow what you see.** A split, gradient or frame mask on a cropped clip is laid out
  on the visible picture, not on the parts the crop hides.
- **Pans are not mistaken for black bars.** A clip filled by a slow pan is no longer "fixed" with a
  crop on top of it.
- **The AI says what it really did.** It marks a part of your request done only when an edit
  delivered it, never says you chose something you were not asked, and before giving up on a part it
  is shown the tools it has not tried yet — sound effects included.
- **The AI no longer grades itself on requirements it guessed from your wording.** Parts of a
  brief such as a shot count, "every clip reframed", a sticker or arrow, "export an MP4", "remember
  this for next time" and a number of cutaways used to be pulled out by pattern and turned into
  checks. They were often wrong: an arrow marked "(optional)" became a must-have, a long brief with
  no shot count got "at least 3 shots", and the automatic centred crop every landscape clip gets in
  a vertical video counted as "reframed". A run could pass those checks after one step and stop with
  your brief unfinished. The AI now lists your request's parts as its own plan and works through
  them. Only the video length the AI read from your own words (or a length set by the app) and the
  pace of a reference clip you attach are still checked automatically. The AI also no longer
  refuses a stock clip because of a cutaway count it guessed.
- **"Continue" messages keep your brief.** A follow-up such as "load the tools and complete the
  task" used to replace the original request as what the AI was working toward, and its history
  was filled with its own progress notes instead of your brief. Follow-ups now carry on with the
  request they refer to.
- **Colour matching no longer stops the run.** Measuring a shot's colour ended the whole run with
  "The AI run stopped unexpectedly".
- **The AI stops claiming it cannot do things it can.** It was told, wrongly, that it could not
  track a subject or find sound effects, and that you had chosen the default font. It could
  track subjects with the masking tools, sound effects were in the music search all along, and
  nobody chose a font. The run summary no longer claims you asked for things you did not ("you asked
  for stock" from "no stock transitions").
- **Music fades out when you ask.** The AI can fade, level and EQ a clip it names itself; before,
  it needed you to select the clip first and gave up in agent runs.
- **A fade to black is not reported as a black-frame defect.** The self-review flagged the fade
  you asked for, and the AI "fixed" it by ending the fade half-way.
- **Looking at a frame takes about a second, not half a minute.** A frame check re-built the
  whole timeline; it now builds only the clips on screen, pixel-identical to the export.
- **The AI's frame checks show moves where the export puts them.** A keyframed position was applied
  unscaled to the smaller frames the AI looks at, so a pan across a wide shot showed black bars the
  export did not have.
- **Masks fixed to the frame stay where you drew them.** A mask fixed to the frame, or on an
  adjustment layer, landed in the wrong place in the monitor on any project larger than 1280 px (a
  1080×1920 vertical included) and in the AI's frame checks. The export was already right.

- **The preview keeps playing through captions.** Every caption template animates, so the desktop
  monitor needed a new caption image from the engine for every frame, asked for them one at a
  time, and held the whole picture while one was out: playback froze at nearly every caption. The
  engine now draws a stretch of a caption's frames in one go, the monitor asks for them about two
  seconds ahead, and a frame that is late is shown with the nearest frame of the same caption
  instead of stopping the picture. A paused frame still waits for its exact caption (at most
  1.5 s), so what you stop on is what the export draws.
- **Styled captions stay styled when the engine is busy.** One slow answer used to swap a styled
  caption for the plain white fallback for ten seconds. Now only a caption the engine cannot draw,
  or an engine that stays unreachable, falls back, and the monitor says "Preview text approximate".
- **Pause and play resume where you stopped.** Pausing did not remember where playback had got
  to, so pressing play again, or any edit landing while paused, jumped back to where you last
  pressed play.
- **Playback no longer stops by itself.** An edit, an assistant change or a finished import while
  playing stopped the preview and pulled the playhead back. The preview now keeps playing and
  picks up the change, and clicking the scrub bar or a marker while playing carries on from there.
- **Scrubbing follows your hand.** Each move of the scrub bar queued its own decode behind the
  last, so the picture only caught up after you let go. The preview now always shows the latest
  position it can reach.
- **Phone footage plays upright.** A rotated clip previewed from its proxy was turned twice and
  showed sideways while the export was upright.
- **Long videos open in the preview.** A video longer than about 35 minutes at 60 fps (70 at
  30 fps) failed to load in the monitor.
- **Less work per frame.** The monitor no longer re-plans the frame on every screen refresh (four
  times per frame on a 120 Hz display), re-uploads photos, titles and captions to the GPU every
  frame, or waits for a whole clip's sound to decode before showing its first frame. Planning a
  frame no longer grows with the square of the number of clips on a track.

### Changed

- **The timeline has a new look.** The timeline and its toolbar are redesigned as a calm,
  neutral editing surface, in both dark and light themes:
  - **Clips.** Each kind has its own colour: teal video, blue audio, orange text, a darker
    orange for captions, red shapes and purple effect layers. The picture or waveform fills the
    whole clip under a thin name bar.
  - **Selection and playhead.** The selected clip has a white ring (black in light theme). The
    playhead is a thin line with a shield-shaped head.
  - **Track controls.** Hide, mute, lock and solo are always visible, dimmed until you use them.
    A new **⋯** button on every track opens the track menu, which before only opened with a
    right-click. It also works from the keyboard.
  - **Speed.** Sped-up, reversed, frozen and ramped clips show a badge such as `2×`.
  - **Transitions** show a small bow-tie on the cut.
  - **Markers** are a flag on the ruler with a faint line, so they no longer look like a second
    playhead.

  Nothing about how the timeline works has changed: every shortcut, gesture, menu and
  screen-reader label is the same ([ADR 0198](docs/adr/0198-timeline-revamp-nle-skin.md)).

- **Stock is now Elements.** The left-rail tab that searched Pexels is called **Elements** and
  sits second, right after Assets — the shelf for everything you put on or into the picture that
  you did not film. Photos and videos are its **Photos** and **Videos** sub-tabs instead of a kind
  drop-down; they share one search box, so switching re-searches the same words. If you left the
  rail on Stock, it reopens on Elements. The Settings group is now **Photos & videos (Pexels)**.
  Saved projects, credits and the agent's photo and video tools are unchanged.

### Added

- **The AI restyles a text overlay it already placed.** Its words, a designed style, size, font,
  colour or position — instead of deleting and re-adding it. A new style keeps it where it sits.
- **The AI looks at your clips before cutting them.** It can see any clip as it was shot, whole
  and uncropped, whether or not it is on the timeline — so it picks shots and aims vertical crops
  from what is actually in the frame.
- **Moving vertical reframes.** The AI can pan the 9:16 window across a wide shot, eased, instead
  of a fixed centre crop.
- **Named transitions in one pass.** When you name the transition for a cut (a whip pan, a light
  leak), the AI places that one; the rest are still chosen for you.
- **Freeze frames and reverse from the AI.** Asked to hold a moment or play a shot backwards, the
  AI now can, as the Speed panel always could.

- **Shapes, in Elements.** A new **Shapes** sub-tab adds the six callouts a screen recording or
  a product demo needs: a highlight box, a filled box, an ellipse, a translucent marker, an arrow
  and an underline. Click one to drop it at the playhead; drag it on the monitor to move or resize
  it, or drag an arrow's tip onto what it points at; style its fill, stroke, corners and arrow
  head in the Inspector. The assistant can add and restyle them too ("box the Export button when
  I say export"). What the monitor shows is what the export draws. Projects with shapes use
  project format 25, which older versions refuse to open rather than lose the shapes.

- **The whole shape library.** About a hundred shapes — stars, speech bubbles, frames, curved and
  hand-drawn arrows, rings, numbered badges — and every Lucide icon, with category chips, search
  and a colour row in the Shapes tab. Drag a tile onto the timeline to place it where you drop it;
  swap one shape for another in the Inspector without losing its colours or place; number your
  steps with badges. The assistant searches the same library ("number each step", "a speech
  bubble over the host"). Shape clips now have their own colour on the timeline and the minimap.

- **Masks and outlines on photos, stickers and titles.** A mask drawn on a photo or a sticker, an
  outline, glow or drop shadow, and a track matte on a title now show on the monitor and in the
  export; before, they were saved and silently ignored. A sticker or a photo can be outlined or
  shadowed without a mask (an outline on a photo is a border), and a title's outline follows its
  letters. The assistant's "outline this sticker" works the same way.

- **Animation for stickers, shapes and titles.** Each can now come in, go out and loop: Fade, Pop,
  four slides, Wipe or Blur on the way in and out, with a length; Pulse, Float, Wiggle, Bounce,
  Spin or Blink while it is on screen, with a speed and an amount. Find it in the Inspector's new
  **Animation** section, or right-click a graphic and choose **Animation…**. A moving exit plays
  its entrance backwards, so a slide leaves the way it came. Every change is one undo, and the
  monitor shows what the export draws. The assistant does it too: "make the arrow pop in and the
  sticker pulse". A title's In and Out have moved there from the Text tab.

- **Photos and Videos: categories, orientation, drag, and picture-in-picture.** Elements →
  Photos and Videos gains category chips (Business, Technology, People, Nature, City, Abstract,
  Backgrounds, Food, Travel, Textures; each is one search of your Pexels allowance, and a repeat
  click spends nothing), an orientation filter that starts on your project's shape, and drag a
  tile onto the timeline to place it where you drop it. Beside **Add**, which still places a
  full-frame cutaway where there is room, **Add as overlay** puts the photo or video over your
  footage at the playhead as a centred picture-in-picture at 40% of its fitted size, under your
  titles, stickers and shapes; resize and move it on the monitor like any clip. The assistant
  still places cutaways only.

- **Lay your own image over the footage, and drop elements where you want them.** An image in
  the media bin (a logo, a screenshot, a cut-out) has an **Add as overlay** button (or
  ⌘/Ctrl+Shift+Enter on the focused card) that puts it over the footage at the playhead, centred at
  40% of its fitted size, keeping its transparency. A sticker or shape tile dragged onto the
  monitor lands at the playhead exactly where you let go. A sticker dragged onto the timeline now
  counts as recent, as a click does.

- **Elements works from the keyboard and reads well to a screen reader.** Every sticker, shape,
  photo and video you add is selected and announced ("Added Fire at 0:12"). On a Photos or Videos
  tile, Enter adds and Shift+Enter adds as an overlay; a sticker's box, corners and turn handle
  move with the arrow keys; Escape or another tab leaves Replace mode. Elements opens on Stickers
  until you add a Pexels key, and **Add Pexels key** takes you straight to the field. A narrow
  media-bin card keeps Add and Add as overlay on one row, with Relink and Remove under **More
  actions** (also Shift+F10). Tiles, chips and search boxes have visible surfaces in both themes,
  shape handles show on light and dark footage, and failures say what happened and what to do.

- **The assistant places elements like a careful editor.** It now knows each sticker and shape
  already on the timeline and where it sits, so "make all the highlight boxes red and thicker"
  restyles the boxes you have, in place, and "remove the stickers" removes only the stickers. Its
  review of an edit notes a sticker over a face, an element under the captions or under
  TikTok's, Reels' or Shorts' own buttons, more than three elements at once, a sticker blown up
  past its sharp size, and a loop that no longer covers its clip — and leaves a callout on what
  it points at. A request for a sticker or a callout is not finished until one is placed, and an
  edit that would put an element entirely outside the frame is refused. Other AI apps connected
  over MCP can find, draw, restyle and animate shapes; stickers are added in the FramePilot app.

- **All 1,595 stickers, in the desktop app.** The Stickers tab now lists the whole Fluent Emoji
  set, shipped inside the installer so every sticker works offline. Chips for **Recent**,
  **Favourites** (a star, or **F**) and the set's nine groups sit beside the collections; a dot
  marks a sticker the project already has; drag a tile onto a lane to place it where you drop it.
  The grid stays quick however far you scroll. A sticker's Inspector section now has **Outline**
  and **Shadow**, and says **Enlarged beyond its sharp size** when a sticker would export soft.
  The assistant searches the whole set too.

- **Stickers, in Elements.** A new **Stickers** sub-tab holds 251 stickers from Microsoft's
  Fluent Emoji 3D set, in thirteen collections, shipped inside the app so they work offline.
  Search by name or paste the emoji itself; click one to drop it at the playhead, a third of the
  frame high, on its own layer. Move, size, turn and fade it like any picture; **Replace…** in the
  Inspector, or **Replace sticker…** on a right-click, swaps it for another and keeps its timing,
  place and animation. A sticker is never treated as footage, and a sticker file that goes missing
  from a project comes back when you open it. The assistant can add them too ("add a fire emoji
  when I say 'this is fire'"). What the monitor shows is what the export draws.

- **The caption check counts rows.** Checking whether captions read now also reports, for every
  caption, how many rows it wraps to and whether any is wider than the frame. When you ask for "no
  more than two lines", the assistant can check every caption, not just the two it looked at.

- **The assistant sees the images you attach.** An image dropped into the AI sidebar now goes to
  the model as the picture itself, not just its size and colours, so it can read the words on a
  logo, recognise the person you want kept in frame, or follow a design's layout. Models that
  cannot read images still get the measured summary. Reference videos work as before.
- **See what the assistant looked at.** Expanding a "Looking at the frame" step now shows the
  frame the assistant was given, instead of a block of numbers about it.
- **92 caption and title fonts, up from 22.** Seventy new families: rounded creator sans
  (Fredoka, Quicksand, Rubik), comic and poster display (Luckiest Guy, Lilita One, Titan One,
  Bungee, Big Shoulders), modern editorial serif (Instrument Serif, Fraunces, Bodoni Moda, Lora),
  retro and pixel mono (VT323, Press Start 2P, Courier Prime) and marker and signature scripts
  (Permanent Marker, Mr Dafoe, Great Vibes, Yellowtail). All are free to ship and use in exported
  video (Open Font License / Apache 2.0). The font picker draws each name in its own face and
  groups them by style.
- **See-through and frosted-glass captions.** Captions can now have see-through letters, where the
  picture shows through them and the outline and shadow stay crisp around them (down to hollow,
  outline-only letters). They can also sit on a frosted-glass box that blurs the video behind it,
  with a glass rim. Set them by hand under Captions → Transparency and glass, pick one of six new
  templates (Glass, Frosted Bar, Glass Pill, Ghost, Hollow, Veil), or ask the assistant for them.
  The export matches the preview.
- **Every caption template revised, plus eleven new ones.** Each template now has an outline,
  shadow or background, so it reads on a bright sky or a white wall as well as on dark footage,
  and each uses a face that suits it. New: Comic, Shout, Bubble, Vlog, Podcast, Gamer, Sticker,
  Luxe, Neon, Pixel and Signature.
- **The assistant measures where a title goes behind someone.** Before it puts a word behind
  a person, it now reads the cut-out on the actual frame — where the head is, where the shoulders
  are — and places the word where the person covers part of it and both ends still show,
  centred on the person rather than the frame, at a size that fits. When nothing can work (a
  tight close-up where the head fills the frame) it says so and suggests easing the zoom or
  putting the title in front, instead of placing it on the face.
- **The assistant checks that your captions actually read.** After styling captions it can
  measure, on the real footage, how well the letters stand out from what is behind them, name
  the captions that don't read (light text on a light shirt, say) and fix the look once for the
  whole track — an outline or a background — then check again.
- **B-roll inserts can dissolve or punch in and out.** A talking head with b-roll laid over it
  used to have "only one real cut" as far as the assistant knew. Where each insert enters and
  leaves is now an edit point: ask to soften the b-roll or make it punchier and every insert
  gets the same treatment. By default inserts still cut on the word, as editors do.

- **Claude Opus 5.5 for the Claude Code login.** Settings → AI → Claude (your Claude Code
  login) now offers `claude-opus-5-5`, and the context meter knows its 1M window / 128K output.
  The model field is now the app's own dropdown instead of the browser's native suggestion list;
  pick **Custom model id…** to type any id, so a model newer than this build still works.
- **Background removal in minutes, not hours (Mac).** Remove background has a new **Speed**
  choice, and the default is **Fast**: a 50-second 1080p clip that took 8–17 hours now takes about
  7.5 minutes on an M1 Pro. Fast uses Apple's Vision framework to find the subject in every frame
  (it keeps what they hold, such as a microphone), then FramePilot removes background objects
  Vision sometimes grabs with the subject, steadies still edges, checks every frame and cleans
  edge colour. **Best quality** is still there for a hero shot and says plainly that it can take
  hours. Both make the same kind of matte, so brush fixes, locked frames, review and export are
  unchanged. Windows has no Fast engine yet and shows no choice. The assistant's cost check uses
  the engine that will really run, so it no longer refuses ordinary clips as "hours long"
  (Smart Mask pack 1.1.0, ADR 0182). Fast is built for a shot with one clear subject: in a
  crowded or dark shot it can grab more than you boxed, and when that happens it now sends the
  whole clip to review instead of looking finished, so you know to run Best quality.
- **Refine only what needs it.** When a Fast background removal flags moments for review, the
  Review panel can now **Refine flagged moments with Best quality**: the slow, most precise
  models re-do exactly those moments and every other frame stays as it was. It tells you how
  long it will take and asks first.
- **Pause works on a running background removal, and the bar is the whole clip.** Pause (or
  starting an export) now stops the job within seconds and keeps the parts already done; Resume
  continues from there. The Jobs tab and the Inspector show frames finished out of the clip's
  total with a time left for the whole job, measured from how fast this run is actually going.
- **Background removal asks for a box instead of guessing, and a fix changes only what it
  fixes.** When you pick the subject with one click and that subject runs off the edge of the
  picture (a head and shoulders cut by the bottom of the frame), one click cannot say where it
  ends, so the Smart Mask pack now stops before the long part of the job and asks you to drag a
  box around the subject with AI Object; drag on the monitor to draw it. On the test clips this
  took the talking-head and portrait subjects from 86% and 96% overlap with the true subject to
  99.7%. Applying a brush fix and re-running now changes the pixels you painted and the frames
  the fix really reaches; every other frame keeps its previous matte exactly, where before a fix
  could shift edges on frames a second away. Edge shimmer smoothing now uses only neighbouring
  frames whose motion it can trust, so it no longer makes rigid subjects' edges crawl (BR7.5,
  BR3.17).
- **A clip blur a mask can limit — a face blur that stays on the face.** Inspector → **Effects** →
  **Add blur** puts a Gaussian blur on the clip (strength is a share of the picture, so it looks
  the same at every resolution); **Add mask** on its row, or a mask's **Limits** set to the blur,
  confines it to the mask, and a tracked mask keeps it on the subject. The assistant's
  `blur_to_hide` ("blur the faces except the host") now uses it instead of refusing. The monitor
  and the export apply it the same way (engine `render/clip_blur.py`, `editor-core/clip-blur.ts`;
  a frame-plan parity case) (E2E.3, E2E.4).
- **Masking end-to-end coverage E2E.3, E2E.4, E2E.6 and E2E.7** (`tests/e2e/specs/masking-e2e-*`):
  pen path → animate → perspective track → constrain → masked blur → preview == export; the
  sidebar's face picker, face-recognition consent and ambiguity questions; a crash mid-job that
  resumes from the worker's finished windows with byte-identical output, and relink → STALE →
  recompute; a project folder with mattes and tracks moved between folders, and (new CI jobs)
  between macOS and Windows. Each spec header names what it simulates.
- **`docs/guides/masking.md`:** one page for masking — tools, tracking, review and fixing,
  limitations, keyboard, troubleshooting, what a computer needs (minimum still to be decided,
  MO-12), privacy and face-recognition consent.

### Fixed

- **Exports with loudness, de-noise, EQ, compression or a limiter finish again.** The pass that
  applies them wrote to a temporary file whose name ffmpeg could not read a format from, so every
  export that asked for one of these options failed at the end. The pass now runs on a file named
  like the export, and is tested with ffmpeg itself rather than a stand-in.
- **A photo or video added into empty time no longer covers your titles and stickers.** When
  there was no picture layer with room, Add (and the assistant) opened a new layer at the very
  front, above every title, sticker and shape; it now opens in front of the footage and under
  them.

- **A new sticker is sharp on vertical and 4K projects.** A sticker added without a size was a
  third of the frame high everywhere, which on a 1080×1920 short or a 4K export is more than twice
  its art and exported soft. It is now as big as it stays sharp there (about a fifth of the
  height); on a 1080p landscape project nothing changes, and a size you set is kept.

- **A title that turns keeps all its letters.** A title rotating through a right angle lost most
  of its word, on the monitor and in the export, because it was turned inside a box as tight as
  its text. It now turns in a square wide enough for it.

- **A b-roll clip the assistant adds no longer covers your stickers, shapes or titles.** When a
  cutaway needed a new layer, it was opened above every other layer, so graphics already on the
  timeline disappeared behind it. It now goes in above the footage and under the graphics.

- **Photos and titles fade, crop and animate in the export.** Opacity, opacity keyframes, fades,
  dissolves, wipes and the other transitions on a photo or a title used to do nothing, in the
  export and on the desktop monitor. A photo's crop was ignored, so an auto-reframed landscape
  photo in a portrait project showed bars. A title's In/Out animation (fade, slide up, slide down,
  pop) only played in the browser preview. All of them now play and export the same way. A title's
  slide now moves a fixed share of the frame height (5%) whatever its length, so the monitor and
  the export agree. A transparent PNG keeps its see-through edges while it fades.

- **The preview plays the mix the export writes.** The editor's preview played each clip's sound
  flat: muting a clip, fading it, ducking music under speech or soloing a track changed the
  export but not what you heard, and reversed or speed-ramped clips were silent. Music played on
  its own clock and could drift up to half a second from the picture. Every clip's sound now
  plays on the preview's own clock with the export's volume, fades, ducking, volume keyframes,
  speed, normalize, EQ and compression. Mono recordings were also 3 dB louder in the preview
  than in the export, and 5.1 camera sound almost 8 dB louder; both now play at the export's
  level. The export dialog's loudness and limiter settings still apply only to the file.
- **The preview shows styled captions exactly as the export draws them.** Template captions were
  drawn by the editor on top of the video, a second rendering that could wrap, place or animate
  differently from the file. They are now the export's own caption, frame by frame: the same
  lines, position, animation, frosted glass and blend mode. An effect lane under a caption no
  longer blurs it in the preview when the export leaves it sharp. Release builds now use the
  preview that composites every layer the export does (it was already the default while
  developing).
- **Captions no longer run off the right edge of the frame.** A caption with a large shadow, a
  big accent word or a large font was drawn from the centre of the frame to the right, whatever
  position it was given. The assistant could see this in every frame it checked and kept
  restyling to fix it, which could not work. Captions now sit where their position says. One
  wider than the frame overflows both edges evenly instead of one.
- **The preview wraps captions where the export does.** A caption placed by position wrapped at
  half the frame width in the editor and at its real width in the export. You saw three rows where
  the exported video, and every frame the assistant looked at, had two. Captions at the top or
  bottom also sat at a different height in the editor than in the export.
- **No more false "caption out of date" warnings.** When a second caption track (such as text
  behind a cut-out speaker) showed the same words, the check said a caption on the main track was
  out of date right after it had been rebuilt. The assistant then rebuilt the captions again and
  again, and finally told you to fix the caption by hand.
- **The assistant no longer loses its emphasis when it restyles captions.** Changing the caption
  font or colour could silently clear the highlighted words. The assistant now also refuses
  shadow and letter-spacing values meant as pixels, and knows when some captions keep their own
  style.
- **"Checking the edit…" instead of a stuck "Generating…".** After the assistant replies it may
  check its last edit in the background. That showed as "Generating…" for up to a minute or more,
  and pressing Stop marked the finished request as cancelled. Now it reads "Checking the edit…".
  Stop or sending your next message skips the check and your request stays completed.
- **A cleaner summary at the end of each request.** Caption changes are one line per caption
  track, not a row per caption with its internal id. The summary no longer says stock footage
  "was never loaded" when you only asked to retime b-roll that was already there.
- **The assistant stops restyling in circles.** After five restyles of the same captions in one
  request, it stops and tells you what it sees instead of trying again.

- **A message sent while the assistant is working is no longer lost.** Pressing Send during a
  run used to empty the box and send nothing. The message is now queued above the message box
  and goes out as soon as the run finishes. You can edit it or remove it until then. One
  message can wait at a time; a second one stays in the box until the queued one is sent,
  edited away or removed. Stop still stops, and hands the queued message back to the box
  instead of sending it.

- **Exported captions now look like the preview.** Outlines were a hairline in the export while
  the editor showed a bold stroke. Shadows came out twice as soft. The browser faked bold and
  italic that the export couldn't draw. Karaoke and "pop" words sat above the line in the
  export. One-word captions on a longer cue slid across the frame inside an oversized box.
  Build-style captions jumped sideways in the preview as each word appeared. All of these now
  match between preview and export.

- **The assistant is no longer blind after you remove a background.** Every frame it tried to
  look at, and every colour measurement, failed once a clip had a cut-out, so it reviewed and
  placed things without seeing them. It sees them again.
- **Claude (your Claude Code login) can look at the edit.** The assistant could not show it a
  frame, so it never checked its own work visually; it now can, like every other vision model.
- **Exports include your captions.** "Burn captions" started unticked and forgot your choice, so
  a captioned short exported with none of them. It now starts ticked whenever the timeline has
  captions and remembers what you pick; exports through MCP follow the same rule.
- **Looks no longer blur or darken the captions.** A vignette, blur or flash over the edit was
  applied to the burned-in captions too, while the monitor showed them crisp. Captions now sit
  above the looks in the export, as they do in the monitor.
- **A title "behind" someone stays behind them.** A second title on the same shot built a copy of
  a copy; a title always covered the whole shot; and a cut-out switched to Subtract in the mask
  list drew nothing, so the title sat on the face. Titles now share the shot's layers with their
  own start and end, and the assistant refuses to put a title behind a cut-out that draws nothing,
  saying to set it back to Add.
- **Titles fit the frame, in the font you chose.** A title at 20 % of the frame height ran off both
  sides of a vertical video; the assistant's width estimate could be a third off. It now uses the
  real widths of the bundled fonts, and the export draws titles in their chosen family and weight
  instead of a plain default face.
- **A caption can't be dragged onto a layer that doesn't show it.** Moving a caption onto a text
  layer made it vanish from the export; it is now refused with the reason.
- **Asking for "film grain" finds film grain.** Effect search matched a whole phrase at once, so the
  assistant told you effects that exist did not. Each word is matched now, best matches first.
- **Footage descriptions are about the right words and are remembered.** A b-roll clip was compared
  against the whole script instead of the words under it, and a description was fetched again every
  time; both fixed.
- **The assistant no longer suggests deleting the clip that carries your audio.** Its "buried
  picture" check pointed at the original shot under a title-behind cut-out, and its repeated-take
  check flagged the cut-out copy as a duplicate.
- **Captions no longer flash a word for a split second, or split names and phrases.**
  Generated captions could put "Hi," on screen for an eighth of a second, show a surname on
  its own ("Shamra" then "Dotto"), or end a caption on "1,50,000" with "subscribers" on the
  next — and then the AI's own caption check rejected those flashes, so it kept re-captioning
  and fixing cues by hand in a loop. Every caption is now on screen long enough to read (at
  least a quarter second, the same bar the check uses), names and numbers stay with the words
  they belong to, and when the AI highlights a phrase such as "stop scrolling" it keeps that
  phrase on one caption so the highlight can land on it.
- **The Jobs panel tells the truth about a long job.** It used to draw a full bar beside the word
  "prepare" and a time left that was off by hours, because it showed one step's counter as the
  whole job's. Each job now shows the step it is on by name ("Finding the subject · 71 of 300")
  with that step's own bar and time left, how long the job has been running, and a moving bar
  for steps that cannot be counted, such as loading models. Pausing a running job now says
  "Pausing after this step" instead of appearing to do nothing. Why background removal itself is
  slow, and the plan to fix it, is in `plan/background-removal-ai/13-SPEED-AND-PRODUCTION-READINESS.md` (SP0).
- **The Inspector and monitor are quieter.** The mask toolbar no longer covers the picture
  whenever a clip is selected; it appears when you open the Inspector's **Mask** tab, and the
  move/scale handles are back the rest of the time. The Inspector names the clip by its file
  and shows its time range, not internal ids, and the id footer is gone. Punch-in folds away
  under **Position & size** until you open it, and Speed shows its duration note and
  **Apply**/**Reset** only when there is something to apply or reset.

- **The desktop program monitor shows your clip again instead of a black frame.** The monitor
  reads media with `fetch()`, and the desktop's `fp-media://` scheme did not allow those reads
  from the editor window, so every frame failed to load ("Failed to fetch"). The scheme now
  answers the editor's own origin, and no other.

- **`pnpm packs:register` registers Smart Mask with no setup.** It used to stop and ask for an
  LGPL-only ffmpeg and a folder of exported model graphs, neither of which you can download. The
  script now builds the ffmpeg and exports the graphs from the pinned checkpoints itself, once,
  and reuses both afterwards. The register scripts also build the pack CLI on a fresh checkout.

- **A tracked mask can be fixed through something passing in front of it.** On a frame the
  track got wrong, drag the mask onto the picture — its handles now sit where the tracked mask
  is drawn, and the edit is kept relative to the track instead of moving the mask on every
  frame — box whatever is in front of it with **Exclude region**, and **Re-track from
  constraints**. The tracker follows the boxed object from that frame, ignores it, and continues
  the track from your correction; the rest of the track is kept exactly. On the real-texture set
  this recovers every long partial occlusion (4 of 4; 0 of 5 before). Re-tracking from
  constraints now also really continues the pinned track (it used to re-measure from the
  playhead), and a corrected mask draws the same in the monitor and the export (MK7.7).
- **Mask tracking on dim, heavily compressed footage** no longer carries the noise of the frame
  the mask was drawn on into every other frame: the reference is averaged with the first frames
  that verify cleanly (night plate at proxy quality 0.522 → 0.46 px median, under the 0.5 px
  gate), and a shadow sweeping across a tracked plane no longer bends it (MK7.7).
- **Mask tracking holds on real footage, and says when it is not sure.** Measured on real camera
  texture moved by a known camera (MK7.5): a tracked plane used to slide by up to 10 px on
  low-light footage and a shape's vertices by up to 57 px, all reported as confident, and a
  partial occluder produced frames up to 40 px wrong that the review list never showed. Every
  plane and every shape vertex is now registered against the frame the mask was drawn on, so
  nothing accumulates (worst frame 0.1-0.5 px at camera quality), and confidence is an
  independent check of where the plane actually sits, so all 92 measured-and-wrong frames in
  the set reach the review list. Re-tracking from a constraint now stops where confidence comes
  back instead of re-measuring good frames to the clip edge, and a one-frame flagged range is
  re-measured so its constraint frame is exact. Numbers and the two rows still open:
  `plan/background-removal-ai/MK7-TRACKING-GATES.md`.
- **Tracked masks now show on the program monitor.** The monitor never loaded track artifacts, so
  every tracked mask read "Mask not previewed yet" — and an effect it limited (a face blur) covered
  the whole frame in the preview while the export limited it. The monitor loads each track (with
  the export's refusal order) before presenting a seek.
- **Background removal, mask tracking and hover highlight read imported media.** The desktop
  stores imported media relative to the project file; the pack jobs refused any relative path
  ("The media file could not be located"), so every imported clip was refused. They now resolve it
  against the project folder, as the export does.
- **A background removal that stopped with the app resumes.** The resumed run hit the folder the
  stopped one left and failed as "already staged"; it now adopts that folder, keeping the worker's
  finished windows.
- **The worker is no longer killed for its own working space.** The watchdog held the whole job
  folder (decoded frames, finished windows) to the size budget meant for the finished cut-out, so
  short clips were stopped mid-job; the cut-out keeps that budget and the folder is held to free
  disk space minus 1 GB.
- **Running Remove background again replaces a stale or broken one**, instead of stacking a new
  matte on the old one that kept refusing the export.
- **STALE shows in the Inspector right after a relink**, not only in the media bin, and a stale
  finding about a matte that has since been replaced no longer lingers.
- **Re-track from constraints keeps the constraints**, so the next re-track can use them.
- **A run's edits apply in order.** When an assistant run produced two edits back to back (a
  cut-out, then a title behind it), the second was refused as stale; they now apply one at a time.
- **"Animate path" on the only keyframe** now says to move the playhead and press Animate there;
  it used to say to reshape the path, which edits the one shape.

- **"The white car", "the silver car" and "the black ball" now resolve.** When you ask the
  assistant to mask an object by a white, grey, silver or black colour and several of that object
  are on screen, it used to ask you to pick most of the time, because the image model behind the
  colour check cannot tell those colours apart well. FramePilot now also measures each candidate's
  colour from the picture itself — decoded exactly as the export decodes it, reading the middle of
  the object rather than the background — and picks only when the measurement and the model agree;
  otherwise it still asks. On the colour test set that was held out while this was tuned it picked
  every one of 144 named colours (52 of them white, grey, silver or black) and never picked an
  object that was not the colour named; before, it picked 109. If the engine cannot measure, the
  assistant behaves as before (AM2.7).
- **Fix a clip's mask to the frame from the Mask tab.** A shape, split, band or gradient on a
  clip now has a **Fixed to** control: **Frame** holds it still on the output frame while the
  picture moves, scales or rotates under it; **Picture** makes it move with the shot again. While a
  frame-fixed mask is selected, the monitor draws and edits it in frame pixels, and the clip's
  other masks stay visible as dashed outlines. The assistant can do the same ("keep that window
  still while the shot pans"). A background removal, key, track matte or tracked mask follows the
  picture and cannot be fixed to the frame; the control says so by not offering it, and the
  assistant is told why. The mask keeps its numbers when it changes space, so on a moved or scaled
  clip it lands in a different place; drag it back on the monitor.
- **Outlines, glows and shadows for cut-outs.** Once a clip is cut out (background removal, a
  drawn shape or a key), the Mask tab's new **Edge style** section adds a CapCut-style outline, an
  outer glow or a drop shadow around the subject: pick a preset (White Outline, Sticker, Neon Glow,
  Drop Shadow…) or set the width, colour, offset and softness yourself, or ask the assistant for
  "a sticker outline around me". The export draws exactly what the monitor shows, and each change
  is one undo step.
- **Masks on adjustment layers, and masks fixed to the frame.** Select an adjustment layer and
  open its new **Mask** tab to draw a rectangle, ellipse, pen or freehand path, split, mirror band
  or gradient on the monitor: the effect then applies only inside it (blur a face, grade the sky),
  with the same feathers, modes, keyframes and undo as a clip's masks. The mask stays put on the
  frame. A clip's shape masks can be fixed to the frame too, so a moving or zooming shot slides
  under a window that does not move; the export draws both exactly as the monitor shows them.
- **The assistant can make split screens, gradients, shape masks and track mattes.** Ask for "a
  split screen", "darken the top of the frame", "a heart around her face" or "put this video inside
  the title" and it uses the same Split, Mirror, Gradient, Shapes and Track matte tools as the Mask
  tab — placed on a subject it found, on the frame, or where you said in numbers, never at a
  position it made up.
- **Track mattes and text as a mask.** In the Mask tab, **Track matte** uses another clip or a
  whole track as this clip's mask: put a title above a clip, pick it, and the clip shows only
  through the letters ("video inside text"). Alpha uses the source's shape, Luma its brightness
  (white shows, black hides), and either can be inverted. The source stops being drawn on its own
  — it is the matte now — and the edge can be grown, softened and cleaned. It works with animated
  and moving titles, scaled or rotated clips, other masks in the same stack, and effects limited to
  it; a matte that would read itself is refused with a plain explanation. The monitor reads the
  matte with the export's own placement rules, and on desktop a title matte is drawn by the same
  engine the export uses.
- **Shape masks: heart, star, polygon, speech bubble, arrow and rounded frame.** The new
  **Shapes** tool (H) on the monitor's mask toolbar draws any of them into the box you drag —
  pick the number of points for a star or sides for a polygon beside the toolbar. What you get is
  an ordinary path mask: move its points, bend its curves, feather, keyframe or track it like
  anything you drew by hand. The rounded frame is two masks, the outer shape and a subtracted
  inner one, so its border can be feathered without a seam.
- **Split, mirror and gradient masks.** Three new tools on the monitor's mask toolbar: **Split**
  (S) cuts the picture along a line you drag — the classic split screen; **Mirror** (M) keeps a
  band between two parallel lines, for filmstrip and mirror looks; **Gradient** (G) fades the
  clip (or an effect limited to it) from where you press to where you let go, and Alt-drag makes
  it radial for a vignette or a spotlight grade. Each has its own handles — move the line, turn
  it (Shift in 15° steps), widen the band, soften the edge — typed fields in the Mask tab, and
  keyframes like every other mask. They combine with shapes in the same stack (add, subtract,
  intersect…), limit effects, work on adjustment lanes, and the monitor draws exactly the pixels
  the export writes: every byte of 21 new test cases at three sizes matches between the two.

- **The assistant can find "the car", "the dog" or "the red car".** Ask it to mask an object and
  it now knows what the object is: the Subject Intelligence pack names each detected object's
  kind (car, truck, dog, bottle, laptop and the other everyday things it recognises), so "the
  dog" in a shot with a person and a dog picks the dog, and "the truck" never picks the car.
  When two things could both be meant ("the pet" with a cat and a dog, "the car" with two cars)
  it still shows you the choices and waits. With the Visual Embed pack installed, a colour can
  settle it: "the red car" next to a grey one picks the red car, and when neither car is red it
  asks instead of picking the closer colour. Something it has no name for ("the wheelbarrow",
  "the sky") still asks you to click it once. This needs the next signed releases of both packs
  (Subject Intelligence 1.1.0 and Visual Embed 1.1.0); until you update them, object requests
  ask you to pick exactly as before.
- **Ask the assistant for a mask.** In the AI sidebar you can now say "remove the background",
  "hide her face", "darken everything but the presenter" or "put the title behind him", and the
  assistant uses the same masks, the same packs and the same review list as the Mask tab. It
  never draws a shape by guessing: a mask comes from something FramePilot detected or measured,
  or from numbers you typed yourself as a size or position in that same message ("a box 20%
  from the left, 50% wide") — a "20" that is a duration, a count, or something you wrote
  several messages earlier is not taken as a coordinate. "Blur all the faces" now masks every
  face in a crowd rather than stopping at twelve, "her hair" asks you to click the hair rather
  than masking all of her, and a choice the assistant asked you to make can no longer be made
  by the assistant. It tells you how many moments need a look and never calls a
  mask verified — only your review does that. A long background removal is not started behind
  your back: the sidebar shows roughly how long it will take and a **Start** button, and it then
  runs like any other background removal while you keep editing. If a pack is missing, the
  sidebar shows the exact install offer. When it cannot tell which person or object you mean, it
  shows you the choices as thumbnails and waits — it never picks for you. Remembering who is who
  across a project is off until you turn it on for that project, runs on your computer only, and
  **Delete identity data** removes everything it stored in one step. After a mask lands, the
  sidebar says how many moments need a look and opens the Inspector's review list. A blur limited
  to a mask, split-screen and shape masks, and a title that follows a tracked subject are not
  available yet, and the assistant says so rather than approximating one. A grade the assistant
  limits to a mask is the clip's ordinary grade, so the Inspector's sliders change it. It can
  also see which clips already have masks and what they do, so it does not mask a clip twice.
  Desktop app only. Support can switch the whole feature off with `FRAMEPILOT_AI_MASKING=off` (desktop,
  read at runtime) or `VITE_FRAMEPILOT_AI_MASKING=off` (browser build); it is on in development
  and off in packaged releases for now. Off, the assistant is not offered the masking tools in
  any mode, including Cmd+K and suggestions, and masks already in a project are untouched.

- **Remove the background from a shot.** Inspector → Mask → **Remove background** cuts the subject
  out so something else can sit behind it. It runs entirely on your computer, through the Smart
  Mask pack, and nothing downloads until you approve the exact offer on screen — its size and its
  licences included. Before you start, the row tells you roughly how long it will take on *this*
  computer and how much disk it needs; a long job asks you to confirm. While it runs it says which
  stage it is in, how far through it is and how long is left, and you can keep editing: selecting
  another clip does not lose the job, and the result still lands on the right clip. Finished parts
  show cut out in the monitor as they arrive, and the timeline draws a striped band over the part
  still being processed, so a half-finished clip never looks finished. When it is done, the
  moments it was not sure about are listed with a reason in plain words; **Looks right** clears
  one, `J` and `K` step between them, and Keep and Remove brushes fix a moment and re-run only
  that part. **VERIFIED** appears only when every frame has been checked — never just because a
  job finished. **Put text behind subject** builds the shot in one undoable step, and the
  Inspector warns you when there is nothing behind the clip, because the removed area would
  export as black. Export counts anything you have not checked and says so, and never blocks.
  Without the pack, every AI masking tool stays visible and disabled with the reason attached, so
  you can see the capability exists and what would enable it.

- **Track a mask.** A mask can now follow what it covers. Pick how it should move — position;
  position, scale and rotation; perspective, for a sign or a screen on a wall; or shape, which
  follows a path's own points for something that bends — and which way to go: forward to the clip
  edge, backward to its start, both ways, or a single frame. The measurement is stored beside the
  project rather than as thousands of keyframes, so a long track costs a small file and the mask
  keeps its own animation on top of the motion.
- **Tracking review, and frames you can promise.** Every tracked frame carries a measured
  confidence, and the ranges that fall short land on the same review list as background removal.
  Fix the mask on a bad frame and lock it: that frame becomes exact, and re-tracking measures
  outwards from it in both directions instead of starting the clip over.
- **Tell the tracker what to watch, and what to ignore.** Two new monitor tools place a point on
  texture the tracker should follow (T) and drag out a region it must ignore (X) — a hand passing
  in front, a reflection — before the track runs.

- **Clean up a matte's edge.** Mattes and colour keys share one clean-up group: denoise the
  speckle, crush the near-transparent haze and lift the near-opaque, delete specks outside the
  subject and fill pinholes inside it, move the whole edge in or out, soften it, then slide the
  softened edge back where you want it. "Sharp" edge mode is now a preset over the same group
  rather than a separate switch, so the two never disagree.

- **Key out a colour.** A new mask kind qualifies the picture itself: pull a green or blue
  screen, or isolate a hue for a secondary grade, with hue/saturation/luma, RGB, luma or sampled
  colours. Click the eyedropper and pick the backing off the monitor (Shift adds a second colour
  for a hot spot or a shadow); set each range's softness, keep the shadows an actor casts, and
  switch on despill to take the spill off the skin and hair. It shows on the monitor exactly as
  it exports, and to cut a subject OUT of the backing you invert the mask, like any other.

- **Mask an adjustment layer.** A mask drawn on an effect layer now limits that adjustment on
  both the monitor and the export, for every effect in the catalog — so a blur, a glitch or a
  grade on an adjustment lane can cover a region instead of the whole frame. The mask stays where
  you put it on the frame, and animates on the layer's own clock, so moving the layer never moves
  the mask.

- **Limit an effect to part of the picture.** Every effect on a clip now has an "Add mask"
  button in the Inspector's Effects tab. Click it and draw: the shape you draw limits that
  effect instead of cutting the clip out, so a blur can sit on a face and a grade on the sky
  while the rest of the frame stays untouched. The mask list's Target menu moves a mask between
  the clip's cut-out and any effect on it at any time, and it is one undo either way.

- **Draw and animate masks by hand.** Open a clip's Mask tab and draw rectangles, ellipses, pen
  paths (Shift for 45° lines) and freehand shapes right on the monitor. Move, reshape, rotate,
  add and delete points, bend tangents, set feather and expansion with on-canvas handles, zoom in
  to 800% with a pixel grid, snap to edges and other masks, or do all of it from the keyboard. The
  Inspector lists every mask (reorder, hide, lock, colour, blend mode, invert) with exact pixel
  values and keyframes, including an "Apply to all keyframes" mode. Mask keyframes show on the
  timeline and can be dragged. Copy masks between clips and save them as presets in the project.
  Every edit is one undo.

- **See what a click will pick.** With AI Object on the desktop app, the object under the pointer
  is tinted before you click, so you know what the click will select. Hovering changes nothing in
  your project; it pauses while a background removal or export is running.

- **The Edge brush works.** When reviewing a background removal, paint over hair or a blurred edge
  with the **Edge brush** and press **Apply fix**: that band is matted again, so the edge comes back
  soft instead of chewed. It never paints the cut-out itself — only Keep and Remove do that.

- **A Jobs tab for long-running work.** On desktop, the right rail's new **Jobs** tab lists every
  background removal and mask track in the project — running, waiting, paused or finished — with
  its clip, progress and time left, and Pause, Resume, Cancel and Show clip. Show clip takes you
  straight to the clip in the Inspector.

- **Background removal shows on the preview exactly as it exports.** A clip with a removed
  background now previews cut out, with the same edge, edge shift, feather and clean-edge colour
  the export uses, including sped-up, reversed, rotated and variable-frame-rate clips. While
  removal is still running, unfinished moments show the original picture and the monitor says
  "Processing background removal". A new Flagged mask view highlights the frames background
  removal marked for review.

- **Masks on the preview now match the export exactly.** The program monitor draws a clip's whole
  mask stack (any number of rectangle, ellipse and path masks, every combine mode, invert,
  expansion, inner, outer and per-vertex feather, and masks that limit a colour grade or LUT) with
  the same algorithm the export uses, down to the last pixel value. Select a masked clip to switch
  the monitor between Overlay, Mask only and Checkerboard views of the mask. Mask kinds the export
  cannot render yet show "Mask not previewed yet" instead of a wrong picture.

- **The background removal engine, ready for testing.** The Smart Mask pack that follows a subject
  through a clip is built: it cuts the subject out with two AI models, checks its own work frame by
  frame and lists the moments it is unsure about for you to review, keeps frames you locked exactly
  as you approved them, redoes only the part of a clip your fix affects, and carries on from where
  it stopped if the app quits mid-job. It is not downloadable yet: a licence question about one
  model and the minimum hardware are still being decided.

### Security

- **A link planted in a project folder can no longer make the engine write outside it.** The
  engine saves a reference's measurement beside the file; a symlink at that name (in a project
  shared as a zip, or cloned) made it overwrite or create the file the link pointed at. The link
  is now ignored and replaced by a real cache file. The same goes for the export's audio pass,
  whose fixed temporary name beside the export could be a planted link, and background-removal
  data now counts a linked file as missing instead of reading through it.

### Performance

- **Stickers, titles and shapes slow an export far less.** Each one used to be blended across the
  whole frame, and a sticker was resized and its outline redrawn on every frame although neither
  had changed. Now each is blended only where it is, and a resize or outline is reused until
  something about it changes. The exported video is identical, pixel for pixel. On a 4K test
  timeline with 20 stickers (five outlined, five turning) their cost per frame fell from about
  240 ms to about 68 ms, and the 3-minute export takes 1.17× the time of the same timeline without
  them, where it took 1.61×; a turning sticker still pays for its rotation on every frame.
- **Playback in the monitor shows the frames the export renders, and draws each one once.** The
  monitor now draws each frame of the project at the same instant the export does. A 60 fps clip
  in a 30 fps project used to show frames in between that the exported video never contains; it
  now shows exactly the exported frames. On a 60 Hz display each project frame used to be drawn
  twice; it is now drawn once. On a 4K test timeline with an animated mask that is a third less
  drawing work per second, and the display keeps its full 60 Hz where it used to slow to about
  48 Hz. Scrubbing and paused frames are unchanged.
- **Exports with a background-removal matte are about a third faster.** Cleaning the colour fringe
  around a cut-out subject used to do arithmetic on every pixel of every frame to change only the
  thin edge; it now works on the edge alone, copying the cleaned edge pixels instead of blending
  the whole frame, and the rest of the matte's per-frame work no longer builds several full-size
  scratch copies of the frame. On a 4K test timeline the export went from 1.98× the time of the
  same timeline without a matte to 1.32–1.45× on a Linux build machine (the target is 1.5×). The
  exported pixels are identical, byte for byte.
- **The preview now measures itself.** The program monitor records its own frame times, dropped
  frames, seek-to-picture time and memory, so performance claims come from the app rather than
  from a stopwatch. On a 3-minute 4K timeline with four layers and a title, playback on an M1 Pro
  drops fewer than 1 frame in 500 and a seek shows its picture in about 35 ms.
- **A clip with a 4K background-removal matte now plays in the monitor.** It used to show one frame
  in twenty seconds and take over half a second to show a seek: the cut-out's edge work ran on the
  main thread and its matte files decoded one frame at a time next to the video decoding. The
  cut-out is now drawn on the GPU, matte files decode on their own background threads (several
  frames at once, the ones about to be shown first), and the monitor reads a small copy of the
  edge-colour data made at its own size instead of the full-resolution one. On a 3-minute 4K
  timeline with four layers, a title and a 4K matte, an M1 Pro now drops 1 frame in 600 and shows
  a seek in about 50 ms. The picture is the same: it still matches the export within the same
  checks as before. The desktop app makes that small copy in the background after background
  removal finishes (a few minutes for a long 4K clip); until it is ready the matte plays from the
  full-resolution files, noticeably better than before but with some dropped frames, and seeks
  are fast either way.
- **A background removal with its default soft edge costs the monitor less.** Its small copy now
  also holds the cut-out's outline at the monitor's size, so the monitor no longer decodes the
  full-resolution outline every frame (about 16 ms of background work per frame on a 4K clip).
  Cut-outs with a sharp edge or any edge adjustment still use the full-resolution outline, because
  those adjustments change the edge before it is scaled. The picture is the same as before.

### Fixed

- **"The white car" no longer picks a silver one.** Measured on the real model, the colour check
  behind requests like "mask the red car" was reliable for colours such as red, blue or green, but
  now and then took a silver car or ball when asked for a white or grey one. It now asks you to
  pick whenever white, grey, silver or black are too close to call, and it picks a car that is
  plainly the colour you named even when the background tints its crop. After the first such
  request it answers in about 2 seconds instead of loading the model twice, and it no longer
  risks running a 16 GB Mac out of memory (AM2.6).

- **A background removal whose files are gone shows it as soon as the project opens.** When a
  project opens, FramePilot already checks that every background removal's files are there and
  readable. The Inspector and the export dialog now show that result straight away, with the same
  "run Remove background again" sentence the export uses, instead of only after their own slower
  re-check answers (BR4.15).

- **The export reads background-removal mattes as untrusted files.** The files a background
  removal leaves in the project are written by a Capability Pack, so the export now opens them the
  way it already opened them for frame checks and the monitor's copy: local files only, Matroska
  only, a bounded picture size and two decoder threads. A file named `matte.mkv` that is really a
  list of other files (a concat or playlist file) is refused instead of decoding whatever it names;
  a real matte exports exactly as before (BR4.16).

- **Variable-frame-rate clips export in the same colours as every other clip.** The export
  decoded phone and screen-recording (variable-frame-rate) clips with whatever ffmpeg was
  installed on the machine, and every other clip with the ffmpeg bundled with the render engine.
  The two convert colour slightly differently, so on a Mac with Homebrew's ffmpeg those clips came
  out a few levels off the monitor. Every decode the export does (including background-removal
  mattes) now uses the bundled one (BR2.8).

- **On Apple Silicon Macs the monitor shows the colours the export writes.** The export's decoder
  on those Macs turns video into RGB slightly differently from the one the monitor copied (up to 3
  levels per channel), so every clip was a shade off in the monitor, and a colour key could cut a
  visibly different edge (up to 82/255 at the edge of a keyed gradient). The monitor now uses the
  same conversion as the export on the machine it runs on; on an M1 Pro the keyed frames match
  the export exactly. Other machines are unchanged.
- **The preview/export parity check runs green on a Mac.** Its list of known failures is now kept
  per graphics renderer, so a difference measured only on the CI machine's software renderer no
  longer fails a run on a Mac's GPU, where it does not occur.
- **Masks from older projects export exactly as before on clips that start later in the
  timeline.** An animated mask from a project made before the mask stack could draw one edge a
  pixel off on some frames when its clip did not start at 0 s. The upgrade now keeps the numbers
  the old version drew with, so every frame is identical again. A project upgraded before this
  fix picks it up when its `.v21.backup` copy is opened again.
- **Dragging a mask on the monitor is responsive again.** Every pointer move re-rendered the whole
  editor (a review shortcut subscribed it to all mask-tool state), roughly doubling the monitor's
  work per move; only the parts that follow the drag re-render now.
- **A colour-key mask draws correctly in the monitor.** A key limiting a clip's picture (not one
  limiting an effect) was drawn with the wrong GPU program, so the monitor could show the clip
  wrongly cut or not cut at all. The export was never affected. Three preview/export parity
  checks with a colour key (alone, combined with shapes, and with every edge-refinement control)
  now run on every change, so this cannot come back unseen.
- **Preview performance runs no longer hang now and then.** About one measurement run in ten
  stopped until it timed out. The cause was the development server reloading the editor when a
  file changed during the run; measurement runs now use a server that does not reload, fail
  immediately if the editor is replaced anyway, and name the step they were waiting on if one
  ever hangs.
- **A mask's expansion now exports.** Growing or shrinking a mask by a fixed amount showed in the
  editor but was ignored when exporting (only animated expansion worked); the same applied to a
  cut-out's fixed edge shift.

### Changed

- **Masking diagnostics carry no identifying details.** The events that report background
  removal, tracking, AI Object hover, pack health and export time now pass through one allow-list
  of counts, codes and durations: the pack worker no longer logs its request id and a committed
  track no longer logs the clip and mask it belongs to. Exports now log how long they took and how
  many masks and mattes they carried (never which ones), so export time with mattes can be watched
  in the beta. The events, and the dashboards a maintainer can build from them, are listed in
  `docs/runbooks/masking-observability.md`.
- **Relink media, and background removal knows when footage changed.** On desktop, the media bin
  can point a clip's media at another file (undoable). FramePilot then compares the frames of the new
  file with the ones a background removal was made from; if they differ, the removal is marked out
  of date with "Media changed since background removal ran — run Remove background again", and an
  export refuses it with the same sentence instead of drawing a wrong cut-out. Locked frames and
  relinked media are now checked by the FramePilot engine, so these checks also work in the
  installed app.
- **Background jobs queue instead of competing.** Background removal jobs run one at a time, a
  quick request goes ahead of a long job at its next step, jobs pause while an export runs, and
  unfinished jobs pick up again after you restart. Quitting while one runs asks first. A jobs list
  (pause, resume, cancel, show clip) is ready for the editor, and a diagnostic file with job
  outcomes and timings (no file names, media or project details) can be exported when you need help.

- **The desktop app can now run background removal jobs behind the scenes (no button yet).**
  When the Smart Mask pack is installed, the app runs a job on your computer, checks every file
  the pack writes (only the expected files, their fingerprints, and that each matte frame lines
  up with the exact frame of your footage) and only then saves it inside the project, under
  `.framepilot-derived/mattes`. A job can be cancelled, a changed project throws the result
  away, and running the same request again returns the saved result at once. Fixes you paint
  and frames you lock are saved with the project, and a locked frame is proven unchanged on
  every re-run. Before starting, the app checks there is enough free disk space and says how
  much is needed. When a project opens, missing or changed background removal data gets the
  same message the export shows. Media that changed after a relink can be re-checked by
  comparing decoded frames. Pack status now also says when a build can't download packs, and
  names the hardware a pack needs before you download it. "Clean unused mattes" removes only
  results nothing in the project still uses.

- **Exports draw background-removal mattes (engine; the Remove background button is not
  released yet).** A clip's AI matte now exports with its soft edges, edge shift, Sharp or Smooth
  edge mode, clean edge colour (the old background's colour is replaced inside hair and motion
  blur), invert, opacity and any combination with shape masks, including a matte limiting a
  colour grade. Every matte frame is matched to the exact source frame the export draws, through
  trims, speed changes, reverse and speed ramps. Before rendering starts the export checks the
  matte's files against the fingerprints saved in the project, and stops with one clear
  instruction instead of drawing a wrong cut-out: "Background removal data is missing — run
  Remove background again", a changed or damaged file, a clip trimmed beyond the removed range
  ("update the background removal for the new range"), or media that changed size. Rotated
  phone clips and anamorphic footage are supported: the matte lies on the picture as you see it.

- **Variable-frame-rate footage exports the right frames.** Phone and screen recordings with a
  variable frame rate used to export a neighbouring frame now and then, because the decoder
  resampled them to a constant rate. The export now picks each frame by its own timestamp, so
  cuts, speed changes and mattes land on exactly the frame you saw. Constant-frame-rate
  footage exports exactly as before.

- **The program monitor composites every layer the export does (development builds).** A new
  WebGL2 compositor draws the frame from the same frame plan the export uses: every picture layer
  back to front, stacked and picture-in-picture clips, hidden tracks, gaps and speed changes, with
  no timeline sent to the one-clip fallback player. Pixels go through the export's own YUV-to-RGB
  conversion and resampling arithmetic, so colours no longer drift a few levels from the export
  (BT.709 proxies were up to 9/255 off). Release builds keep the previous monitor until the
  parity work is complete; `VITE_FRAMEPILOT_PREVIEW_COMPOSITOR=legacy` switches it off.

- **Exports draw every shape mask exactly.** Rectangles (now with rotation and rounded corners),
  ellipses and curved paths render in any number and any mode (add, subtract, intersect,
  difference, lighten, darken), with invert, opacity, expansion, inner and outer feather,
  per-vertex feather on paths, animated paths, and masks that limit a colour grade or LUT to part
  of the picture. Edges use exact pixel coverage and a true distance feather, computed the same
  way on every platform, so the preview can match the export byte for byte. Masks upgraded from
  older projects still export exactly as before. Mask kinds that are not ready yet (AI mattes,
  colour keys, split and gradient masks, track mattes, tracked or frame-fixed masks, masks on
  adjustment layers) stop the export with "Disable the mask to export now" instead of rendering
  something different from what you drew.

- **Masks are now a stack on each clip (project format 22).** A clip can hold any number of masks —
  rectangles, ellipses, paths, and (coming) mattes, keys and track mattes — each with a mode,
  feathers and keyframes that stay glued to the footage through trims, splits and speed changes.
  Opening an older project upgrades its masks automatically and renders them as before; the desktop
  app first saves a copy of the original as `<project>.v21.backup.fp.json`. A project saved by a
  newer FramePilot now says "Update FramePilot to open this project." Splitting or head-trimming a
  clip also no longer slides its effect animations along the footage.

- **Masks on anamorphic and rotated phone footage draw undistorted.** Importing media now records
  its pixel aspect ratio and display rotation (`Asset.media.pixelAspectRatio` and `rotation`,
  project format 22), and masks are measured on the picture as you see it: a 1440×1080 HDV clip is
  1920 wide, a portrait phone clip is 1080×1920. Media imported earlier reads as square and
  unrotated until it is imported again.

- **One description of an exported frame, shared by the export and (next) the preview.** The render
  engine's per-frame decisions (which layers, in what order, which source frame, where, how
  opaque, which transition) now live in `render/frame_plan.py`, and the export compiler uses them
  instead of its own copy; renders are unchanged. `framePlanAt` in `@framepilot/editor-core` is
  its TypeScript twin, held to the engine's answers by parity vectors in
  `tests/fixtures/frame-plan` (regenerate with `pnpm frame-plan:vectors`). An inventory of what
  today's program monitor draws for each case (`plan/background-removal-ai/PX0-INVENTORY.md`)
  found that any text overlay sends the desktop monitor to the one-clip fallback player, and that
  speed-ramped clips are admitted to the canvas without following the ramp. Internal groundwork
  for preview/export parity (PX0/PX1); no user-visible change yet.

- **The assistant's self-check no longer fills the sidebar.** After an edit, the check's verdict
  and every note it raised used to stack up as separate cards under the reply. They now sit in one
  "Self-check" row that shows the verdict and how many notes it has; open it to read them. The row
  turns amber when a check failed, so you can still spot one without opening it.
- **Long plans are readable again.** In the Plan panel, steps that wrapped onto a second line
  used to draw over the steps below them once the plan was longer than the panel. Each step now
  wraps in its own row. Steps also no longer show stray `**` markers from the assistant's
  formatting.
- **The Inspector uses the full width of its panel.** The extra padding around it is gone, so
  controls line up with the panel edges and the clip header and status bar sit flush.
- **The assistant spends less time thinking while it carries out a plan.** Once it has
  decided an edit, the steps that apply it now think briefly instead of at length; deciding,
  checking and fixing a failed step still get the full effort. Most of an agent turn's wait
  was the model thinking, including on steps that only placed what it had already chosen.
- **Fewer pauses while the assistant browses effects and transitions.** It can now look up
  several styles at once instead of one per step, and each step was a wait of ten to thirty
  seconds.
- **The assistant stops re-reading the timeline after its own edits.** Every edit's result now
  says where the clips landed, and an edit that changed nothing says what the clip already
  holds. In recent runs one step in ten was the assistant reading back what it had just done,
  each a wait of ten to forty seconds.
- **Transitions and captions are checked the moment they land.** Every transition or
  caption edit now reports "verified" (or the first problems) in its own result, so the
  assistant no longer spends a separate step asking whether the edit took.
- **Claude (your Claude Code login) answers faster between steps.** The next Claude
  process is started while the current step's tools run, which takes about a second off
  every model call in an agent turn. Set `FRAMEPILOT_AGENT_SDK_PREWARM=0` to turn it off.
- **The self-check's repair pass no longer thinks at maximum effort.** After an edit, the
  assistant's own repair attempt was running at the deepest thinking setting and taking
  up to half a minute to conclude nothing needed fixing. It now thinks as much as any other
  fix step, the routing call at the start of each turn thinks least, and both are visible in
  the context meter.
- **The assistant makes more of its edits in one go.** While carrying out a plan it is asked to
  issue every edit it already knows in the same step, instead of one edit per step with a full
  round trip between them.
- **Evening out exposure, matching shots and applying a look no longer lead to guessed
  grades.** When shots have not been measured yet, the assistant is now told once which shots
  to measure, to measure them all at once, and then to try again. It used to get a separate
  "measure this, or wait for indexing" line for every shot, skip it, and grade every shot
  with the same made-up numbers.
- **The self-check stops judging your edit against words nobody said.** When speech
  recognition invents a transcript for audio with no speech (wind, music), the check now
  skips "dead air" and "markers match the words" instead of warning about silence before a
  fake first word and markers that don't match invented dialogue.
- **"Claude (your Claude Code login)" now defaults to Claude Sonnet 5.** It spends your Claude
  subscription, and Opus used it up fast enough to stop long sessions part-way. A model you
  picked yourself is kept.
- **The assistant learns from what you keep and what you undo in the desktop app.** Edits
  the assistant applies are now remembered as accepted, and undoing one (Cmd+Z, the Undo
  menu or the History panel) is remembered as rejected. Before, the desktop app remembered
  neither, so its sense of your taste never grew.

- **The landing page's hero is one centred column.** The three-fact slate that sat beside
  the headline competed with it for the first screen; the work FramePilot is built for now
  closes the features section instead.
- **Far fewer tick-marked rules across the marketing site.** Ticks are a measurement axis,
  so they are now drawn only where something below them is positioned along one — 36 combs
  on the home page became 8, and 34 on pricing became 3. Everything else is a hairline.
- **The corner bin behaves like a bin.** It carries no label: pointing at it lifts the lid
  and fans out the editors the intro threw away. Tools now fall on a real trajectory, land
  inside the bin rather than beside it, and the bin takes the impact.
- **A better intro.** The orbit has a visible path and depth of field, the logo arrives
  softly and recoils with each throw, and a render bar shows how long the wait is.

### Fixed

- **The desktop monitor shows titles and captions exactly as they export.** With the layer
  compositor, text is drawn by the render engine itself, so letter shapes and edges match the
  export. When the engine is not running the monitor still shows text and says "Preview text
  approximate". In the browser build, a timeline the browser cannot play now says "Preview
  unavailable for this timeline in the browser" instead of showing a technical error.
- **Rotated anamorphic footage exports with the right shape.** A phone or camera clip that is
  both turned (portrait metadata) and anamorphic was stretched along the wrong edge, so it came
  out squashed. The monitor's layer compositor now also sizes it the same way.
- **Variable-frame-rate clips show the same frame in the monitor as in the export.** The
  monitor's layer compositor picks each frame by its timestamp, as the export does, instead of
  assuming a constant rate.
- **Splitting or cutting a range out of a speed-ramped clip keeps its timing exact.** The
  pieces could come out a frame or two long or short, and the edit was refused.
- **Masks and trackers stay where you put them.** Updating a mask or a tracked region moved
  it behind any colour or blur added after it, which changed how the shot looked.
- **Tracking and subject detection follow phone footage correctly.** Variable-frame-rate
  video (most phone recordings) could be read at the wrong moment, so a mask drifted off
  its subject.
- **Local shot descriptions no longer invent on-screen text** such as "unknown" or words
  borrowed from the description, and a shot with several keyframes is now described from
  all of them instead of only the last. Describing footage also starts faster.
- **Finding similar shots keeps finding locally described footage.** Each search was
  quietly erasing the shot descriptions it needed.
- **An on-device footage pack is not removed or updated while it is in use.**
- **Clearer messages when something can't run:** analysing a clip with no audio names clips
  that do have audio; local transcription that isn't installed says how to install it or
  pick a hosted provider; and a project outside the engine's folder names the folder the
  engine is using.
- **The on-device footage understanding packs now actually run in the desktop app.** With
  Visual Embed and Visual Describe installed, imported footage is labelled and described on
  your machine — no API key, and no frame leaves the computer — and searching your footage
  uses the same local model that indexed it. Before, both packs installed and passed their
  health check but the app never called them.
- **Local shot descriptions describe the shot.** The on-device describer was returning
  fragments of its own instructions ("who or what the shot is of") instead of what was in
  the frame. It now writes what it sees, and a description that only repeats the prompt is
  discarded rather than saved.
- **Downloadable packs can actually be installed.** Tracking, subject detection and the
  on-device footage understanding packs could not have run once installed from the pack
  catalog: the bundled runtime was not self-contained, was not marked runnable, lost its code
  signature on macOS, and most packs could not find their own models during the install check.
  All four are fixed and proven with a real install.
- **The assistant can tell a repeated take from a different moment.** Asked to remove
  duplicate takes, it could delete two different shots from the same camera file, because it
  had no way to see which clips play the same footage twice. It now sees exactly which clips
  repeat another and leaves distinct moments alone.
- **The run cost shown for an AI edit matches the model that did the work.** Parts of a run
  were priced as a fixed model class, so a run on a large model under-reported its cost and
  some quick internal steps were priced as the wrong model.
- **Masks show in the preview.** Masks — and tracked masks following their subject — used
  to appear only in an exported video; the preview showed the whole frame. They now play in
  the preview with the same shape, softness, inversion and motion as the export.
- **Tracked masks now follow the subject in your export.** A successful track used to be
  saved without moving the mask. "Follow silhouette" in the Inspector works, long clips no
  longer fail to segment, tracking stays in sync on footage whose frame rate differs from
  the project's, and following a point keeps the mask the size you drew it.
- **Transcribing a clip with the AI no longer erases other clips' transcripts.** With a
  hosted speech-to-text provider selected, asking the assistant to transcribe one clip
  replaced the words of every other clip in the project.
- **Local transcription can be set up on builds without the downloadable pack.** Settings
  used to stop at "catalog is not configured"; it now uses the local whisper setup.
- **Clearer answers for footage with no sound.** Beat and silence detection on a
  video-only clip is reported as "no audio track" instead of failing, and transcribing one
  no longer shows a wall of ffmpeg output.
- **The assistant stops chasing searches that cannot work.** Without footage search set
  up, it now says so instead of repeatedly trying visual search.
- **`framepilot render` shows progress** while it works.
- **FAQ rows are separated when closed.** The dividers were nested inside `<details>`, so
  they only appeared once a question was already open.
- **A tool being thrown away no longer appears twice.** It lingered on the intro's orbit
  for a quarter of a second while its copy flew to the bin.

### Added

- **Settings → Memory shows what this project remembers, and can reset it.** The
  preferences the AI saved on the project (audience, brand, caption style, pacing, export
  platforms — and whether you said so or it inferred them) are listed, with a **Reset AI
  memory** button. A **Reset timeline** button empties every track and marker while
  keeping your media, transcript and memory. Both ask once before acting and are ordinary
  edits — undo brings everything back.

### Fixed

- **An edit you undid can be made again.** After using Reset timeline (or deleting a track
  by hand), asking the AI for the same change it had made earlier did nothing at all — the
  app recognised the request as one it had already carried out and skipped it, then failed
  the run with "Track not found". A repeat is now skipped only when it truly would change
  nothing; otherwise it is made again.
- **Silence analysis reports the threshold you asked for.** Asking for a quieter floor
  measured correctly but was described back with the default numbers, so the AI told you
  "9 silent stretches under -30 dB" for a reading taken at -40 dB. The answer now names the
  level and gap length it actually used.
- **The AI knows your indexed footage is searchable.** On a project indexed with a
  TwelveLabs key entered in Settings, the AI was told there was no key and that visual
  search returns nothing — so it asked questions instead of looking at the footage it could
  already search. Indexed footage is now described as searchable whichever backend holds it.
- **Reading a long asset is no longer cut short.** `describe_footage` was stopped after two
  minutes on footage that takes about that long to read, losing the AI's only look at the
  material. It now gets the same allowance as building a footage map.
- **A stuck transcript no longer fills the project.** Speech recognition on near-silent
  audio (wind, room tone) could loop, repeating one phrase hundreds of times and making the
  whole transcript unusable. A phrase repeating five or more times in a row is now trimmed
  to two copies.
- **Caption chips no longer swallow the picture.** Asking the AI for a white background
  behind captions could produce a chip thousands of pixels wide — the padding was written
  in the wrong unit and nothing checked it. The AI now sees each template's real chip
  numbers when it browses styles, is refused a value in the wrong unit with the range it
  should use, and `verify_captions` reports an oversized chip and a caption too short to
  read. A style search that names a real template in the wrong category now returns it
  instead of nothing.
- **Reframing a landscape clip can no longer letterbox a vertical edit.** A crop whose
  shape does not match the frame is refused with the black bars it would produce and the
  frame-filling crop to move instead; pass `allowLetterbox` if the bars are the intent.
- **The AI keeps its understanding tools after transcribing.** Writing a transcript or
  adding a track no longer counts as starting the edit, so footage analysis stays available
  until the first real cut lands.
- **The end-of-run summary says what the AI never had.** If your request named stock,
  b-roll, music or colour work and the AI never loaded that tool set, the summary now says
  so, with the tools that were never offered. A run that stops because its next step was
  already done says that, rather than ending silently.
- **Markers are checked against the words.** A labelled marker whose words are not spoken
  within two seconds of it is flagged in the self-check, so "Hook" cannot sit on the wrong
  line.
- **Usage counts cached tokens.** The session's token and cost readout now includes prompt
  tokens served from the provider's cache — previously a cached run could read as a tenth
  of its real size.
- **A router alias is called out.** Choosing a model like `openrouter/auto` now warns at
  the start of a run that the AI cannot look at frames or size its context, and suggests
  pinning a model.

### Changed

- **Buying and activating FramePilot now runs on Dodo Payments.** Checkout, the receipt,
  your invoice, and the license key that unlocks the app all come from Dodo Payments
  instead of Freemius. Buying is one click from the pricing page to a hosted checkout —
  no overlay to load, and nothing an ad blocker can break. Activation works the same way
  it always did: paste the key from your email into the app on first launch. Signing a
  machine out now frees its slot properly, so moving to a new computer no longer needs
  support. Offline editing is more generous too — a license keeps working for 30 days
  without a connection, up from 7.
- **The AI's summary counts changes, not operations.** Restyling one caption track used to
  close with "Applied 435 edits" over a list of deleted cue ranges — the engine rebuilds the
  whole track to restyle it, and the report showed you that rebuild. It now reads as the one
  edit it is, with the operation count kept beside it.

- **Stock cutaways can go over your footage.** Asking the AI for b-roll during a talking-head
  take used to fail: stock could only land where the timeline was empty, so on a single
  continuous take the only place left was after the end of the edit. A stock clip now goes on
  a layer in front of what is playing, exactly like a clip you place yourself — and it is
  still refused when it could not cover what is underneath, which is the case where the
  preview and the export would disagree.

- **Automatic preparation on import no longer spends money without being asked.** Importing
  media always prepares the free, on-device part — the measurements the AI reads on every
  clip. The paid parts follow what you have set up: labelling runs only if you have added an
  embeddings key, and written descriptions are never produced by an unattended import. Ask
  for them and they run as before.
- **Browser-only: the web editor no longer prepares media as you import it.** Preparation
  moved into the desktop app, where it can see everything you add — files you drag in, stock
  you download, and clips the AI acquires for you — rather than only some of them. In a
  browser the understanding features report themselves as unavailable instead of filling in
  the background, even when a local engine is reachable. The desktop app is unaffected.
- **The AI can see what is on each clip.** Ask it to "match the third clip to the first" or
  "drop the duplicate takes" and it works from what the footage actually looks like —
  framing, brightness, warmth, movement, sharpness — instead of guessing from clip names and
  timings. It reads that as words it already has, so it costs you nothing per request and
  never has to stop and look at a frame.
- **Colour is measured, not invented.** Three new things to ask for: match one clip's colour
  to another, even out the exposure across a track, or apply a look — warmer, cooler,
  punchier, flatter, brighter, darker, cinematic, clean — at a subtle, medium or strong
  amount. The AI decides what you want; the numbers come from measuring both shots, so
  "a bit warmer" means the same amount of warmer on dark footage as on bright. When a shot
  cannot be matched all the way, it says so and says why, rather than reporting success.
- **Transitions are chosen for a reason, not picked from a list.** Ask for transitions
  "where they belong" and the AI reads each cut: a jump cut gets softened, a change of place
  gets a dissolve, and a cut that simply continues the action is **left as a cut** — an
  unmotivated dissolve is the classic amateur tell. It tells you every cut it deliberately
  left alone, so silence is never mistaken for an oversight.
- **After an edit, the AI tells you what changed on screen.** "New cut at 0:12, now a wide
  shot, a stop brighter" — and if a problem was already in your footage before it started, it
  says so and leaves it alone unless you asked.
- **What the AI knows about a shot is now a structured record, not a sentence.** Every
  described shot carries its subject, what is happening, where it is, the framing and
  camera move, the mood, any on-screen text transcribed word for word, and a short
  summary. Before this it was two sentences of prose, which read well and could not be
  used: you could not ask for "the wide shots outside", and nothing could read a title
  card back to you. The summary is still what search matches on, so nothing you could
  find before is harder to find now.
- **Descriptions no longer need an embedding key.** They used to be produced as a
  side-effect of the paid indexing pass, so a machine set up for local, keyless
  understanding got none at all. They are now their own step over the shots FramePilot
  measured itself, and they run from a configured vision provider *or* from a local
  Describe pack — whichever is available, local first.
- **Describing is polite about the machine.** It runs one clip at a time, lowest
  priority, stands down when memory is short, and stops after about a minute and a half
  on any one clip so it can check whether you have started working again. Whatever it
  finished is kept; the next pass picks up where it left off.

- **Background footage indexing gets out of your way.** It now pauses completely while an
  export, a preview render, a frame grab or a review batch is running, and picks up again
  a couple of seconds after the machine is quiet. It also measures every clip in your
  library before it starts describing any single one, so the AI knows something about all
  of your footage within the first minute rather than everything about the first clip.
  Importing while a job is running no longer means waiting for it to finish: a new clip is
  measured next. Killing the app mid-index loses nothing — the next start resumes exactly
  where it stopped, and never leaves a half-written clip behind.

- **Your footage is measured on import, with no key and no setting.** Media understanding
  used to start only if you had configured an NVIDIA or TwelveLabs key, so on a fresh
  install nothing was ever looked at and the AI knew nothing about any picture on the
  timeline. Every imported clip, every stock download and every photo is now measured
  locally — where the shots start and end, how bright, how warm, how sharp, how much it
  moves — and a key buys only the extra layers on top. Nothing leaves your machine for
  that, and the "Automatic preparation" toggle is gone because there is nothing left to
  turn off.
- **Settings says which layer actually ran.** The media-intelligence panel reported one
  number that could mean three different things. It now reads
  `measured 61/61 · labelled 0/61 · described 0/61 — described needs a vision provider`,
  so "your footage has been looked at" and "your footage has been described" are never
  the same sentence again.

### Fixed

- **One speed change no longer freezes the rest of the track.** After setting a clip to a
  fractional speed like 1.3x, every later timed edit anywhere on that track — trimming a
  different clip, moving one, splitting one — was rejected, and the message blamed the
  retimed clip you had not touched. Speed changes land on your project's frame grid, and
  the check that guards them now measures on that same grid instead of demanding an exact
  fraction of a second no frame boundary can sit on.
- **Retimed clips can be trimmed, split and cut again.** Tightening a sped-up shot, or
  splitting one you had put in slow motion, could come back refused — the render engine
  still moved the clip's in/out point by the same amount as its edges, which is only right
  at normal speed, and then rejected the very edit it had just made. Freeze frames lost
  their held frame, reversed clips gave up footage from the wrong end, and a split of a
  speed ramp cut in the wrong place and left both halves playing the whole original curve.
  All four now follow the speed, so a trim lands on the frame you asked for whatever the
  clip's speed, and any animation or ramp on it stays anchored to the same footage.
  (`engine/python`)
- **Reversed and freeze-frame clips keep their real timing.** The one map that relates a
  moment of your footage to a moment of the edit treated any reversed clip as playing
  forwards at normal speed, and a held frame as a normal-speed walk through its source
  range. Everything that reads that map — captions, the transcript as it plays, the "where
  did this moment end up" answer, and the AI's own verification — was therefore wrong for
  those clips. Reversed footage now maps backwards at its real rate, a freeze holds the
  frame it is holding, and speech is no longer captioned over a silent held frame.

- **Local visual understanding actually installs.** The two packs that let FramePilot
  recognise and describe your footage on your own machine — no key, no upload — could not
  be installed at all. Every attempt failed while downloading, because the models were
  pointed at addresses that had never held them. They install now, and the first run
  fetches what they need and checks every file against a recorded fingerprint before it
  is allowed to load.
- **Photos are looked at like every other clip.** Every still in every project was silently
  skipped when footage was measured — sixty photos in a test project came back with nothing
  at all, and nothing said so. Stills are now measured like video.
- **Clips the AI downloads are indexed like the ones you import.** Stock clips added by
  the AI or from the Stock panel were never registered with the media engine, so the AI
  went back to a montage it had just built and was told it knew nothing about any of it.
  Every acquired clip now takes the same path an imported one does.
- **The monitor's volume slider and mute work on every clip.** On projects the preview
  plays through the streaming engine — freshly imported footage, or a timeline too long
  to decode ahead — dragging the volume down or hitting mute changed nothing you could
  hear. One control now governs both preview engines, footage and music alike.
- **The agent stops when the request is met.** A run that read the timeline and made its
  edit in one step was treated as still "inspecting", told to keep reading, and re-applied
  a position-relative request ("move the last clip to the front") against the timeline it
  had just changed — three of six live runs ended with the wrong order. The run now
  recognises a landed edit as execution and finishes after it.
- **The agent no longer fixes things you did not ask about.** A project whose footage was
  already letterboxed before the run had "Crop each to fill the frame" put in front of the
  model every turn, and again when it declared the request done — so "swap the first two
  clips" came back with every clip cropped. Findings the footage already had are advisories
  for the review, never orders during the edit. Measured on the two reorder cases:
  first-pass 33% → 100%, one operation per run, a tenth of the cost.
- **A run that made the edit no longer reports itself as failed.** With "Plan first" on
  (the default), the drafted plan's read-and-report steps could never be ticked, so a
  correct one-step edit ended "Applied 1 change, but the run could not finish". Steps the
  run never reached are now listed under "Not done"; the verdict comes from the request
  and the edit.
- **A recovery turn offers only the tools the run has loaded**, not every mutation in the
  registry.
- **Captions the subtitle preset wrote no longer fail their own check.** The verifier
  flagged any cue over 12 words while the subtitle preset writes up to 14, so a correctly
  captioned talk was re-captioned in another preset for nothing. One number now, shared by
  the segmenter, the verifier and the hand-cue tool.
- **Lowering a whole music bed is one call.** `adjust_audio` takes a track as well as a
  clip, so a bed tiled from a short file is set once instead of once per tile.
- **The AI panel's copy stops promising a review step.** The contract, the receipt and the
  empty state all said the edit would be reviewed before it applied; edits apply as they
  land and undo takes them back, and the words now say so.
- **The browser's unreviewed-edit notice names the missing engine, not an environment
  variable.** The warning shown on a page without the Python sidecar now says the engine
  is what is missing and how to start it, instead of pointing at a `FRAMEPILOT_PYTHON_API_URL`
  that means nothing on its own in the browser.
- **The new one-call editing tools have activity-card labels.** `remove_filler_words` and
  `tighten_clips` get a human label on the activity cards in the AI panel instead of a raw
  tool name.
- **"Mute the music track" is only suggested when there is music** — a voice-over on an
  audio track no longer earns it.
- **The editing playbooks name the tools that exist**: captions in one call
  (`caption_the_edit`), a speed ramp on one clip (`set_clip_speed_ramp`), a reorder that
  cannot lose footage (`reorder_clips`).

### Changed

- **Runs on the Claude login provider bill less per call.** The run-stable prefix (skills,
  request, agent contract) is sent as the system prompt, where the SDK caches it.
- **A tool that lands hundreds of operations reports eight and counts the rest**, so a
  re-caption no longer carries every cue's timestamp into the next turns.

- **Stock cutaways are held to the number you asked for.** A brief that said "two cutaways I
  never shot" came back with eight stock clips covering fifty of its sixty seconds and six
  whole shots of the editor's own footage buried beneath them. When the request names a
  count, a placement past it is refused with the clips that are already there, and the
  self-check reports the count against the request.
- **"Track them" no longer reports a subject as tracked.** The tracker tool attaches an
  effect with no motion in it; the measured track needs a mask drawn in the editor and the
  automatic tracking tool. The tool now says so, its note reads "Attached tracker (no motion
  yet)", the self-check warns on a tracker with no motion, and the request's criteria state
  the limit up front instead of the review discovering it at the end.
- **A title that cannot fit its box is refused with the size that would.** "Breck, opening
  weekend" was placed at a size where "weekend" needed 119% of the frame width; the safe-area
  check could only say so afterwards. The fit is decided when the title is added, naming the
  largest size that fits the box or the box width the word needs.
- **An automatic reframe says it is a centred guess.** Placing landscape footage in a
  vertical sequence crops it to the frame for you; the note read only "Reframed clip", and
  a brief that asked for the action kept inside the crop "not just centre-cut" got thirteen
  centre cuts described as reframes. The note now says the crop is centred, made without
  subject evidence, and how to move it.
- **An invented tool name is no longer reported as unfinished work.** The receipt listed
  "Get track flags — never succeeded: There is no tool called…" as if a step of the brief
  had been dropped; a name that was never a tool is left out of the "Not done" block.
- **An effect that does not exist is said so, once.** Asked to "lift the sharpness", the
  AI searched the effect catalogue seven different ways and was told "no effects match (0
  in catalog)" each time. An empty search now names the query, the catalogue's real size
  and categories, and says another wording will not help — so the AI tells you instead.
- **Withheld calls are no longer filed as knowledge.** "search_stock withheld" and
  "detect_beats held back" were recorded as established facts and carried into the next
  session. A withheld call learns nothing and records nothing.
- **A new session no longer inherits false facts about the last one's context.** The
  second turn of a run opened with twelve "playbook loaded — its instructions are pinned in
  your context" facts carried from the first, for playbooks that session had not loaded.
  What a run knows about its own context is scoped to that run: it survives every edit
  within it and is never carried forward.
- **The AI can see which tracks carry a mix role.** After labelling its music track the AI
  re-labelled it on twenty-two consecutive turns and finally reported that no track
  carried a role, because none of the timeline views it reads showed one. The role now
  appears on the layer line in its context, in the arrangement line, in `get_timeline`'s
  digest and in `get_timeline_summary`.
- **Music first is allowed.** Laying a bed with a duck target before any picture is on the
  timeline was refused ("names a track with no clips"), which sent the AI back with an
  unducked bed. When nothing on the timeline carries sound yet, the duck is accepted and
  noted as idle until the picture lands; naming an empty lane while another lane already
  carries sound is still refused, with the right lane named.
- **A refusal named a tool that does not exist.** The "you would bury another cutaway"
  refusal told the AI to use `remove_clip`; the tool is `delete_clip`, and it says so now.
- **"Remember this for future edits" can no longer be silently dropped.** A brief that
  stated a lasting preference ended with nothing saved and no mention of it. The request
  now carries a criterion the AI is held to, and the completion report says plainly when
  nothing was written to project memory.
- **"Export both" and "show me a preview first" are now acknowledged, not skipped.** Neither
  can run from the AI panel, and a brief that asked for both was answered with a report
  that mentioned neither, because the export detector only matched file nouns ("an mp4",
  "the video"). An imperative export of the cut itself now counts, a preview request is
  recorded as a deliverable the panel cannot make, and the completion report says where
  both actually happen — the timeline monitor and the Export dialog.
- **A "stop reading, act" turn no longer blocks the AI from looking at its own edit.** The
  run was asked to show a preview before rendering, called `render_preview` on exactly such
  a turn, and was told the turn was for acting; the self-check's own fix instruction named
  a transcript read the same turn refused. Previewing, checking transitions, grabbing a
  frame and reading the mapped transcript are looks at the edit, not at the footage, and
  stay available on that turn.
- **A looping transcript is no longer fed to the AI as dialogue.** On a wind-only take the
  transcript slice — 3,000 tokens of one phrase repeated — rode along on all 290 model
  calls, the single largest fixed cost in the request and an invitation to cut on words
  nobody said. When the loop signature is detected the slice becomes one sentence saying
  the transcript is not usable and why; the words stay on the project for `get_transcript`.
- **The AI's private run memory no longer repeats one rejection eleven times.** Refused
  calls that share a reason are grouped into one row naming the calls, so a new reason
  stands out instead of being buried under copies of the old one.
- **A speed ramp no longer runs the clip into its neighbour.** "Fast in, slow on the
  impact, back up after" on a clip inside a timed 60-second cut was refused five times
  because the ramp recomputed the clip's length and overlapped the next shot. The AI's
  `set_clip_speed_ramp` now keeps the clip's timeline length by default and fits the curve
  into it (`keepDuration`), so the cut around it does not move; pass `keepDuration: false`
  for the length-changing form. Splitting a ramped clip also keeps every ramp point inside
  the piece it belongs to instead of failing validation.
- **The perceptual review — and the export — of a speed-ramped clip with sound no longer
  crashes.** The renderer's ramp time-map was handed a whole array of audio sample times
  and tried to read it as one number (`only 0-dimensional arrays can be converted to Python
  scalars`), which reported "Review could not run" on every edit carrying a ramp.
- **Small argument slips are accepted instead of costing a turn.** `trim_clip` fills in
  whichever edge you leave out from the clip; `search_stock`/`add_stock` accept "footage",
  "clip", "image", "still" and similar words for the two stock kinds.
- **A wind-only recording no longer fails the AI's self-check.** Speech recognition over a
  GoPro take with no dialogue produced one phrase repeated 397 times plus a handful of
  other invented words, and a cut landing inside one of those words was reported as a
  failed edit — over 65 changes that had applied cleanly. When the transcript shows that
  looping signature, cuts through its words are now reported as a warning with the reason,
  never as a failure.
- **Stock footage of the wrong shape now lands over the picture instead of being refused.**
  A taller-than-frame chairlift clip placed over the sequence was refused nine times with
  an instruction to add it and then crop it — while the add was the thing being refused.
  A placement whose only problem is its shape now gets the cover crop applied for it, on
  its own front layer, with the crop visible in the diff and undone in one step.
- **The AI can duck sound that lives on the picture track.** "Duck the wind under the
  music" was impossible because only audio tracks could carry a mix role and the wind was
  the camera's own audio. A video track now takes a role (dialogue, music or sfx) like an
  audio track does, `professional_audio` ducks under it, and the perceptual review measures
  it; the duck intents also accept the same `target` values every other intent does
  instead of refusing "playhead".
- **The AI is no longer refused for cutting off the beat.** A 60-second GoPro highlight
  that asked for cuts on the music's beat lost its entire first assembly — 126 changes,
  including the title and the cutaways — because the AI had declared "hard sync" on the
  beat analysis before the music was on the timeline, and a runtime rule then rejected
  every picture cut it could not check against an onset. That rule, its sticky
  declaration and the `hardSync` option are gone (ADR 0174). Beat detection still measures
  the music; where a cut lands against it is the AI's editorial call, made with the exact
  onset times in hand.
- **The AI can no longer bury one cutaway under another and call it done.** A 60-second
  highlight that asked for two stock cutaways came back with 19 video layers and 37 of its
  48 shots — including every clip of the main footage — sitting completely behind
  something else, with the AI reporting each placement as a success. Placing a shot that
  would cover another cutaway from its first frame to its last is now refused, with the
  buried shot named and the ways out (drop it, move it, or trim one of them); covering the
  main footage, which is what a cutaway is for, is unchanged. Placing the same footage
  from the same point in the file over a moment where it already plays is refused too,
  even when the two placements are different lengths — that includes the same music file
  laid down twice, which does not mix, it just plays twice as loud. And the review pass
  now reports any picture on the timeline that nothing will ever show.
  (`packages/ai-sdk`)

### Added

- **The AI no longer gives up on a beat-synced cut it was about to get right.** When every
  attempt was refused for the same reason, the run used to stop after a few tries even if
  each attempt had fewer cuts off the beat than the last. It now keeps going while the
  number of things still wrong is falling, and stops only when it has genuinely stopped
  improving. (`packages/ai-sdk`)

- **The AI's closing summary now says what it did NOT do.** A run that applied 416 edits
  across a seven-part brief ended with a list of the edits and nothing else — no mention
  that captioning had been refused eleven times and never once worked, or that the audio
  pass failed all ten times it was tried. The summary now carries a short **Not done**
  block: the planned steps that were never completed, and the tools the run never got an
  answer out of, each with the last reason it gave. It appears only when there is something
  to say, is capped at six lines, and is kept when you stop a run — that is when it matters
  most.

- **Asking about footage that isn't in the project yet gets a straight answer.** After a
  stock search, the AI would sometimes ask to describe a result it hadn't downloaded — and
  was told only "not this turn", so it never learned the real reason and never described any
  stock footage at all in one captured run. It's now told there is no such asset, which ids
  do exist, and that a search result becomes an asset only once it's added — and the same
  answer is given whether the request was held for the stage or sent to the engine, so it is
  remembered rather than repeated. Search results now say this up front too.

- **The AI no longer offers to render previews or exports from inside the desktop editor.**
  Those two actions only work through the editor's own Export dialog, yet they were listed
  among the AI's tools on every surface — so it would try, be refused, and (in one captured
  session) try eight more times. The desktop now tells the AI up front which tools it cannot
  run there, and they simply are not offered; the MCP surface, where they do work, is
  unchanged.

- **A refusal that no edit can fix is now remembered for the whole run.** When the AI was
  told "render_preview can't run from here — don't call it again", that memory was wiped
  every time it made an edit, so one session asked eight times in 86 minutes and was refused
  identically each time. Refusals about the runtime itself now survive edits; refusals about
  the timeline still clear when the timeline changes, as before.

- **"Silent" now says what level it means.** Asked whether wind-only footage had any real
  silence, the AI reported "203 silent ranges" — true at the −30 dB detector default, where
  quiet wind counts, and useless as an answer. The silence check now reports the level it
  measured against alongside the count, the AI is told that is a level and not a verdict,
  and the tool explains what "silent" means before it is called.

- **Re-applying a setting the timeline already has no longer counts as progress.** One
  run set the music bed to the −18 dB it was already at ten separate times, and each one
  reset the checks that stop a run going in circles, as if a fader had moved. A change that
  changes nothing now counts only if the AI also learned something on that turn — the same
  rule reads already follow.

- **The AI can measure colour while it grades.** Asked to "measure what's actually on
  screen", it could only do so before it started editing; once cutting began the measurement
  tool was withheld and the AI was told to try again next turn, which never came true, so
  grades went in blind. Measuring is now allowed throughout the edit — the same rule that
  already let the AI look at a frame of its own work — and when a tool really is held back
  for the rest of a stage, the message now says so instead of promising next turn.

- **You can reorder shots too, not just the AI.** Right-click a clip → "Move earlier in
  sequence" / "Move later in sequence". The track re-lays itself end to end, every clip
  keeps its own length and media, and one undo puts the order back. Until now this was an
  AI-only capability: by hand it meant dragging each clip and hoping the gaps worked out.

- **The AI can finally build a speed ramp.** "Ramp into the crash — fast in, slow on the
  impact, back up after" is a normal thing to ask for, the timeline has stored speed curves
  since v15, and the renderer has always played them — but the AI had no tool to make one,
  so it would say it was going to and then quietly not. `set_clip_speed_ramp` takes points
  along the clip with a rate at each; undo restores the previous timing exactly.

- **Reordering shots no longer risks losing them.** Asking the AI to put the last shot
  first, swap two clips, or reverse a sequence now runs as a single `reorder_clips`
  operation that re-lays the track and keeps every clip's length, media and look. Before
  this there was no way to express a reorder, so the AI had to delete the sequence and
  rebuild it — and if the run stopped in between, the footage was gone. Four of six
  reorder runs in the last evaluation lost content this way. Undo restores the previous
  order exactly. ADR 0173.

- **The AI can tighten a whole window of shots in one call.** `tighten_clips` shortens
  every shot in a selection to a target length and closes the resulting gaps in a single
  patch — "tighten this whole section to 3s a shot" is now one operation instead of a run
  of per-clip trims, and one undo restores every previous timing exactly.

- **The AI can cut the filler words out of a talk.** `remove_filler_words` ripple-deletes
  the um's, uh's and other hesitations using the transcript's own timings, so what stays
  is smooth and the empty pockets they left never open up. ADR 0174.

- **A new framepilot.app.** The marketing site was rebuilt end to end around one idea: the
  editors you already use are ripple-deleted into a bin in the corner and FramePilot takes
  the logo slot. Every route (landing, pricing, download, blog, docs, changelog, legal, 404)
  now shares one light, timeline-shaped visual system; the intro plays once per session,
  is skippable, and renders its settled state directly under reduced motion or without
  JavaScript. `apps/website` gains `framer-motion` (already in the monorepo). ADR 0172.

### Fixed

- **A refusal the AI has already hit stops repeating once the project moves.** When adding
  music was refused because the track to duck under was empty, the refusal helpfully listed
  the tracks that would have worked — and that list grew as the edit filled in, so the same
  refusal for the same reason looked new every time and the AI could keep retrying it. The
  advice still adapts; the "you already tried this" check no longer loses track of it.

- **Analysing a track you just added works with the id you already had.** Music and stock
  media arrive with a catalogue id, and the bin then stores them under a longer id derived
  from it — so asking for the beats of a track the AI had just placed, using the id it had
  just used, failed with "not found". It now resolves to the right file, and still refuses
  rather than guess when the id could mean more than one thing.

- **A cut aimed at a word no longer lands one frame inside it.** The transcript tool
  reported which frame a word starts on, but every cut tool takes seconds — so a run that
  read the right frame and then passed the word's measured time had its cut rounded back
  across the word edge, clipping the first syllable. The tool now reports the edit point in
  both units naming the same instant, so either one lands on the same frame.

- **A run that hits the same wall twice now stops instead of paying for it.** When the AI
  proposed an edit the beat grid or the validator refused, it could re-propose a slightly
  different version of the same edit indefinitely: the refusal named the exact times that
  were wrong, so no two refusals read alike and the stop-when-stuck check never matched
  them. One evaluation run spent twenty minutes and $3.93 doing this and left the picture
  track empty. Replaying that same run against the fix: 121 tool calls became 25, 825,000
  tokens became 93,000, and it finishes and reports honestly instead of being cancelled.

- **A speed change now lands on a whole frame.** Retiming a clip used to leave its out
  point between two frames, so the preview and the export could disagree about where the
  cut was. One evaluation turn made 16 speed changes and produced 16 off-grid edges. The
  new duration is resolved against the project's frame rate, and undo still restores the
  original timing exactly.

- **A word too wide for its text box no longer runs off the screen quietly.** Text
  overlays and captions never break a word, so a long one in a narrow box overflowed the
  sides — and because the preview and the export do it identically, nothing looked wrong
  until you watched the finished file. Review now says which word does not fit and how wide
  the box would have to be to hold it, or that the text size is what has to come down. The
  drawing is unchanged: it is reported, not silently reflowed, so what you approve in the
  preview is still exactly what exports.
- **Attaching a photo works.** Every image reference failed analysis and showed a wall of
  raw error data on the chip, because the app choked on a "video" field that images
  correctly don't have. Images now analyze, and when something genuinely does go wrong the
  chip says what happened in a sentence — and tells you whether re-analyzing will help.
- **The message box is usable again.** The AI input had collapsed to a sliver — the
  placeholder cut off mid-word with the "+" and paperclip squeezed against it. It's a
  proper field again: full width, growing as you type up to about eight lines and then
  scrolling, with the controls staying put on the bottom edge instead of sliding down the
  box. It's a pill when you've typed one line and a rounded box once your message wraps.
- **Music can duck the sound it's actually playing under.** Asking for a bed that ducks
  the wind down on a video with no dialogue used to fail: the AI was told to "place the
  dialogue first", so it laid the track at full level instead and the instruction was
  quietly dropped. A refusal now names the tracks it can duck under — including the
  picture track, when the sound you mean is on the footage itself.
- **Audio tracks can be labelled dialogue, music or sfx.** The AI could read those labels
  but nothing could write them, so "duck the music under the dialogue" was impossible on
  any project it hadn't built from scratch. It can label a track now, then duck by role.
- **A title that runs off the frame gets flagged.** The self-check that was meant to catch
  an overlay drifting outside the safe area had never actually looked at one. It does now,
  and it also says when a headline's size or box puts part of it off the picture entirely.
- **Captions stop putting words in b-roll's mouth.** On a project with stock footage or a
  music bed, a caption could be attached to — and timed through — a clip that was never
  speaking, including words the edit had already cut out. Captions and the transcript the
  AI reads timings from now stay with the footage that carries the speech.
- **Rejected edits say what to do next.** A refused split now says whether the cut is
  already there and gives the clip's range; a rejected argument quotes the value it turned
  down and names the one you probably meant; a clash between two clips names the moves that
  resolve it.
- **The AI stops making the same edit over and over.** It would set a clip to the same
  volume fifteen times, add the same transition nine times, and place the same shot on
  three different layers — leaving a sixty-second edit with nineteen video tracks, the
  music bed laid twice and the title card composited on top of itself. It now recognises
  work it has already done and moves on.
- **The same title can't be put on screen twice.** Asking for a headline you already have
  used to quietly open a second layer for it, and the two copies rendered on top of each
  other.
- **Edit cards say what they did.** "Added marker" with no time and no label, "Added asset"
  with no file name, "Add layer" with no lane — one in eight of the AI's own rows told you
  nothing. Markers now read "Red jacket rider · 120s".
- **A check tells you what it found.** "Checking caption sync" looked identical whether the
  captions were perfect or every single word was missing one.
- **A tool that's held back says why.** It used to read "unavailable this turn", with no
  reason and no idea when it would come back.

- **Captions work when b-roll is stacked over your footage.** If the same clip appeared on
  two video layers at once — a cutaway, a second angle, a picture-in-picture — asking for
  captions produced none at all, and asking again produced none again. Two layers meant two
  captions competing for the same instant, and the whole caption pass was thrown away
  rather than one of them. Captions are now laid out one at a time, in order, exactly as
  they play.
- **A run is no longer reported as failed over words nobody said.** When speech recognition
  loops on quiet audio — the same sentence transcribed hundreds of times over wind or music
  — FramePilot already spotted it and said not to trust those timings. It then failed the
  whole edit for cutting through one of those imaginary words. Real speech is still
  protected; the phantom words are not counted, and the report says how many were set
  aside.
- **The AI's finished edits get their perceptual check again.** Every run on this path
  ended "your edits are applied and validated, but were not perceptually checked" because
  the reviewer could not read the engine's own reply. It can now, and if it ever cannot
  again it says which field it choked on.
- **Asking you a question no longer edits your timeline first.** When the AI needed to know
  which clip you meant, it asked — and applied a batch of unrelated changes in the same
  breath, composed before you had answered. It now holds those back and makes them once it
  knows what you meant.
- **Undo restores a moved clip exactly.** Moving a clip and undoing it could leave it a
  fraction of a millionth of a second shorter than it started. Nothing looked different,
  and nothing sounded different, but the file was not the file you had.
- **Caption styling accepts the words designers use.** Asking for bold captions on a dark
  chip could be refused for spelling `bold` instead of `700`, and the captions kept the
  plain default look for the rest of the session.
- **The AI stops repeating work that changed nothing.** Setting a clip to the volume it
  already had reported success, so it kept setting it. It now says the value did not move,
  and where to check before trying again.
- **The AI stops re-trying things this window cannot do.** Asking it to render or export
  from a chat run told it, correctly, to finish the edit and use the Export dialog — and
  nothing stopped it asking three more times.
- **Selection-based audio and tracking tools survive the AI's own edits.** They read what
  you have selected in the timeline, and the AI's very first change made every later call
  refuse as out of date for the rest of the run.
- **The AI stops re-reading the timeline because it forgot where it put something.** When
  an edit made an earlier reading out of date, asking for it back said only "no such
  handle" — the same answer a made-up reference gets — so the AI went and did the
  reconnaissance again. It now says what that reading was and which tool refreshes it.
- **B-roll no longer trips a false "you cut through a word".** Laying b-roll over narration
  could end a run on a cut inside a spoken word — measured on the b-roll clip, which has no
  speech on it at all.
- **The run's budget message says what happens next.** It said it was stopping, then ran a
  final self-check that costs a little more. It now says so.
- **Clearer refusals when the AI gets an argument wrong.** A clip length sent where a
  timeline position belongs now names the position that would have worked, a tool that
  wants your selection says so rather than reporting a typo, and arguments sent to the
  wrong tool name the tool they belong to.

- **The AI can lay b-roll and montages over your footage again.** Asking for a cutaway on a
  talking head, or a photo montage cut to a music bed, was refused every time — the main
  track has picture everywhere, and any second layer was rejected before it was tried. A
  full-frame shot now goes onto a layer in front of what it covers, created for you if there
  isn't one, and the whole thing is a single undo. What the monitor shows is what exports.
  Shots that would only *partly* cover the frame — scaled or repositioned picture-in-picture,
  a see-through or blended layer — are still refused, and now say which of those it was:
  the preview can only show one picture layer at a time, so those really would export
  differently from what you approved.
- **Vertical shorts can take b-roll over the footage again, and it fills the frame.** A
  wide clip dropped into a vertical project is cropped to fit automatically — but if the
  moment was already occupied, that placement was refused for the very black bars the crop
  was about to remove. It now lands on its own layer with the crop applied, in one step and
  one undo. The reverse case is fixed too: two clips of different shapes that letterbox the
  same way are no longer refused, because they look identical on the monitor and in the
  export. What is still refused is a shot that genuinely leaves your footage showing at the
  edges — and the refusal now tells you the exact crop that would close the gap. Stock
  clips the AI downloads also arrive with their dimensions again, which is what lets all of
  this work on b-roll.

### Added

- **"Brewed for 1m 14s"** at the end of a run, so you can see what it cost you in time —
  measured from your message, and still right if you reload or come back to the
  conversation later.
- **A roomier message box.** The text now spans the full width with the controls on their
  own line beneath it, instead of being squeezed between them — which used to cut the
  placeholder off mid-sentence and strand the buttons at the bottom of a long message.
- **If you already pay for Claude, you can now use it in FramePilot without an API key.**
  Settings → AI has a new provider, **Claude (your Claude Code login)**. It signs in with
  the login the Claude CLI already stored on your machine, so there is no key to find and
  nothing to paste — pick it and start editing. If a run stops and says you are not signed
  in, run `claude login` in a terminal and start it again. Desktop only, and captions from
  scene descriptions stay off while it is selected. Two things to know: it can't look at
  frames of your footage the way the API-key Claude provider can, so edits that depend on
  seeing a shot are better on that one; and because your subscription is billed by
  Anthropic, not per request, the cost figures for these runs are shown in tokens rather
  than dollars.

- **You can set what a single AI run may spend and how long it may take.** Settings → AI
  now carries a run budget — `Stop a run after $__ / __ min`. Set it once and it applies to
  every AI run from then on. Runs no longer open by reciting it; when one reaches either
  limit it stops at the next step and tells you what it applied.
- **FramePilot now tells you when it is guessing how much a model can hold.** Type a model
  id it does not recognise into Settings → AI and the field says so straight away: the
  context capacity will be assumed at the provider's floor, and a run budget cannot be
  sized to it. The context meter says the same thing while a run is going — "128K tokens
  (assumed)" instead of a number that looks verified. The id still saves exactly as you
  typed it, so a brand-new model stays usable. Auto-routing ids like `openrouter/auto` get
  a second warning: they pick a different model for every request, each with its own prompt
  cache, so most of your prompt is re-sent and re-billed each time it switches — pinning
  one model keeps the cache.
- **You can point the quick routing step at a cheaper model.** Every turn starts with one
  short call that decides what you asked for — a greeting, a question, an edit — before any
  editing model runs. That call can now go to a smaller, cheaper, faster model while your
  edits stay on the model you chose: set `FRAMEPILOT_TIER_SMALL_MODEL` (and optionally
  `FRAMEPILOT_TIER_SMALL_PROVIDER`) in your `.env`. Leave them unset and nothing changes.
  See [the provider guide](docs/guides/ai-providers.md#model-tiers).

### Changed

- **When the AI goes quiet, it tells you it is waiting.** A model that takes a long time
  to answer used to look exactly like one that had died — an unmoving spinner, with no way
  to tell the difference. After four minutes of silence you now get a quiet line saying how
  long it has been waiting, updating as it goes and disappearing the moment the reply
  arrives. It never appears while the AI is actually writing, however long that takes.
- **A run that runs out of time now stops on time, and tells you what it applied.** The
  limit you set in Settings was only checked between the AI's steps, so a step that never
  came back could run past it indefinitely — one run sat silent for 39 minutes past its
  37-minute limit and then reported nothing, despite having made nine edits. The clock now
  runs on the step itself, and a run that hits it still checks its work and lists the edits
  it made. Pressing Stop is still a cancellation, and reads as one.
- **The assistant stops asking for the same impossible thing over and over.** When it is
  told an edit can't be done — a second picture on top of another, say — it now remembers
  *the reason*, not the sentence, so shifting the clip half a second and asking again gets
  "you already tried this, here's what to do instead" rather than a fresh refusal. One run
  spent fifteen minutes in that loop. A corrected edit that genuinely fits is never blocked.
- **The timeline summary the assistant reads no longer offers a layer nothing can go on.**
  An empty video track above a full one now says it has no free span, in the same words the
  refusal uses — so the assistant plans a cutaway instead of walking into a wall.
- **The assistant no longer gives up when a track or clip is already in your bin.** Asking
  for music or stock it had already downloaded used to answer "place it from the bin" — an
  instruction meant for a person looking at the bin, which the assistant has no way to
  follow, so it abandoned the request. It now places what it already has.
- **Cancelling a music or stock search no longer leaves the assistant with nothing to go on.**
  A cancelled search showed the assistant a failure with no text at all, so it had no idea
  what had happened. Music, stock and automatic-tracking failures now all tell it what went
  wrong and what to try — while the panels keep the shorter wording written for you.
- **The desktop app no longer ships an older, less helpful failure message than the browser.**
  When speech-to-text came back empty, the desktop took a different code path that still
  carried the old dead-end wording. Both now say the same thing, from one place.
- **When something the assistant tries fails, it is told what to do next — always.** A
  failure that named no next move used to send it round the same loop: one run asked the
  same unanswerable question six times. Thirteen such messages were rewritten to say what
  happened and what to do instead, and a build check now fails if a new one is added.
- **When footage hasn't been indexed yet, the assistant is told what to do instead.** It
  used to get back the bare word `not_indexed` and kept asking the same question of the
  same clip. It now hears that indexing may not finish during this run, and to look at a
  few moments directly or work from what it already knows.
- **The AI no longer stacks one picture over another on a second layer.** The preview
  can't show that yet, so it places a cutaway or tells you why it didn't — naming the clip
  it would have covered and where there is room.
- **When the assistant declines to do something, it no longer blames your arguments.** A
  refusal it made on purpose — it won't stack a second picture layer, it won't stretch one
  caption cue across a cut — used to reach the assistant labelled "invalid arguments", so
  it went off adjusting numbers that were already right instead of taking the alternative
  it had just been given. The refusal now reads as one, and the failure card shows the
  same plain sentence.
- **When an AI run fails, you get a sentence you can act on.** Instead of the raw error
  the provider sent back, the failure card now says what happened and what to do next —
  check the API key in Settings, wait and retry a rate limit, check your connection —
  and tells you when nothing on your timeline was changed. The technical text is still
  there, tucked behind "details", for when you want to report it. A tool call the
  assistant got wrong is explained the same way — "add_clip was called without the
  required trackId and assetId" instead of a line of schema jargon.
- **When the media engine is not running, the AI panel says so.** A tool that could not
  reach the engine used to fail with a cryptic `fetch failed`, and the assistant would
  retry the identical call. The card now reads "The media engine is not responding —
  check that FramePilot's engine is running", and the assistant is told to try once more
  and then carry on without that analysis rather than looping on it.
- **A problem your footage already had no longer fails a correct edit.** The agent's
  self-check now grades what the edit *changed*: a finding that was already true before
  the run — five landscape clips in a portrait sequence, say — is reported once as an
  advisory ("Already so before this edit, not caused by it") instead of failing the run
  and spending a repair turn that could not fix it. Anything the request asked for (a
  target length, a shot count) is still held to the letter.
- **Every agent run states its budget up front and stops when it reaches it.** The first
  line of a run now says how many steps, how many dollars and how many minutes it may
  use. If a run reaches its cost or time limit it stops at the next step boundary, checks
  and reports what it applied, and says which limit it hit — instead of spending on
  without landing anything. The defaults are generous (a good long edit fits inside them);
  hosts can set `maxUsd` / `maxMinutes` per run.
- **Every export is now checked against what you asked for.** After encoding, FramePilot
  verifies the file's size and frame rate match the chosen export target, that a
  timeline with sound produced sound, and that the picture and the audio run to the end —
  an export that ends on black, or on a second of silence when the sound was meant to
  continue, is refused rather than handed over. When a check fails, the message says what
  is wrong in plain words ("The export ends on black (1.5 s)") instead of listing internal
  check names.
- **A run that applies edits and then cannot finish says so in one place.** Instead of a
  bare "failed" over a timeline that had changed, you now get a single error card — what
  was applied, why the run stopped, and that undo takes it back — followed by the usual
  receipt of what landed.

- **The timeline has been redesigned.** Every lane now carries its name (`V1`, `A2`,
  `C1`), the ruler labels itself only as finely as the current zoom can distinguish
  (`0:02` where it used to print `00:00:02:00` and clip the first label), and the lanes
  carry a time grid, so a clip's length is something you can count against the ruler
  instead of judging by eye. A cut between two clips reads as a cut rather than a gap.
  Clips are quiet at rest and only show their full colour on hover, so a lane of
  ordinary clips no longer looks like a lane of selected ones — and selection is now
  unmistakable, because the ring is the same orange as the rest of the editor instead
  of the blue that used to disappear against a blue video clip.
- **Keyframes, finished.** A keyframe button on the timeline toolbar records how the
  selected clip looks right now — position, scale, rotation and opacity — at the
  playhead, and takes it away again when you press it there a second time. It works
  across a multi-selection (every selected clip the playhead is inside, in one undo
  step), it stays available when the toolbar is too narrow for the full row, and
  keyframes can now be nudged a frame at a time with the arrow keys instead of only
  dragged. The AI can also take animation *off* a clip now, not only put it on.
- **Snapping is a magnet you can feel.** An edge is caught as it comes near a cut and
  keeps hold until you deliberately pull away, instead of blinking in and out of
  alignment while your hand rests. Holding Alt still turns it off for one drag.
- **The Inspector fits.** Property rows are the 28px they were always meant to be
  rather than 44, nested boxes are gone, and text that had drifted to 8.5px is back on
  the normal scale — the Speed panel now fits on screen alongside Position & size
  instead of being cut off. Dragging a value's bar now actually changes it; before,
  only an invisible label did.
- **The overview strip only appears when there is something to navigate.** It used to
  be a solid bar across the bottom of every project, covering the clips it exists to
  show, and it was drawn a full track-header width to the left of them.

### Fixed

- **An edit you have made before is no longer refused forever.** Every edit a project
  had already committed became permanently un-repeatable: the check that recognises a
  repeat compared the AI's written reason, which is different wording every time, so
  repeating an edit that was already made was rejected with "the proposed edit failed
  authoritative validation" instead of quietly doing nothing — and rejected again on
  every retry. One run spent its whole first turn on it, re-transcribing a recording to
  the words the project already had. When an edit genuinely cannot be committed, the
  message now says why instead of naming nothing.
- **Music is trimmed to the film it plays under.** Adding a downloaded track laid its
  whole length down whatever it was scoring, so a 94-second song under a 50-second talk
  produced a 94-second video with 44 seconds of black on the end. It now stops where the
  picture stops — unless there is no picture yet, which is the music-first montage where
  laying the whole song down is the point. Same for tracks you add yourself from the
  Sounds panel.
- **The AI is no longer cut off mid-edit by a limit nobody set.** For a model we don't
  have measurements for, a conservative guess at how much it could write was being sent
  as a hard limit — so three steps of one run stopped dead at exactly that number, and
  the run ended with the stock footage it had just fetched still sitting in the bin.
  Where the limit is a guess it is no longer sent, and the model writes up to its own
  real maximum.
- **The AI no longer reaches for media you have deleted.** Its memory of your media bin
  kept every file it had ever analysed, and that memory was handed over as fact — so it
  placed a music track from an earlier session that the project no longer had, and the
  edit failed. The memory is now checked against the bin before the AI reads it, and
  file paths are refreshed for anything you re-imported.

- **The AI no longer loses tool calls in transit.** When a reply was cut off part-way
  through asking for an edit, the half-finished request was sent to the tool anyway,
  where it was rejected as malformed — and the run then refused to let the AI try that
  tool again for the rest of the session, because from its side the tool had "already
  failed". A run asked to lay a talking head down, bed music under it and transcribe the
  speech spent three minutes restating its plan and landing none of it. A request that
  does not arrive whole is now discarded rather than half-applied, the step is retried,
  and the AI is told which of its asks went missing so the second attempt is a different
  one. Requests the provider sent in one piece, which used to be dropped without a
  trace, are read too.
- **A run that was cut off no longer reports itself finished.** If the model ran out of
  room mid-sentence after some edits had already landed, the run closed as "completed"
  with whatever it had just promised to do next silently abandoned — you saw a count of
  applied edits and no hint that anything was missing. It now says it stopped early and
  kept the edits so far. And when a step comes back empty because the model spent its
  entire output budget thinking, the message says that, instead of blaming the provider
  for being overloaded — the first is something you can act on, the second was not.
- **Captions no longer get regenerated forever.** The caption checker and the caption
  generator disagreed about which words belong to which cue whenever a cue boundary
  landed within a frame of a word, so the checker reported perfectly good captions as
  out of sync or stale, the AI regenerated them exactly as they were, and the checker
  reported the same faults again. One run burned a hundred operations deleting and
  re-adding an identical caption track, and the rest of its turns on a loop it could not
  win. They now agree, so a clean caption track verifies clean — and a caption that
  really is off its words is still caught.

- **Two titles at the same moment no longer fail.** Placing a clip, caption or text
  overlay where another already sits used to refuse the whole edit with an internal
  "clips overlap on track" error. It now goes on a free lane of the same kind, or a new
  one, which is what lanes are for — for drops in the editor and for anything the AI
  places.
- **Trimming an animated clip no longer slides its animation.** Keyframe times are
  measured from the clip's start, and trimming the front of a clip did not move them —
  so a punch-in placed on a gesture drifted off that gesture, a little further with
  every trim. Deleting a range or ripple-deleting had the same effect. The animation
  now stays locked to the footage.
- **An audio fade can be shortened again.** Dragging a fade handle outward worked;
  dragging it back did nothing at all, so once a clip had a fade you could never reduce
  or remove it by hand.
- **The empty space under the timeline is usable.** A tall timeline panel left a large
  blank area between the last lane and the overview strip; the lanes now sit together at
  the top and dropping media in the space below starts a new lane.

- **The AI can describe your footage again.** Asking it what's in a clip reported "not indexed"
  for footage that was fully indexed — every photo project was affected. Importing a photo indexes
  it on your own machine (the hosted service can't take stills), but the AI was only ever asking the
  hosted service. It now reads whichever one actually holds the footage. If a clip is indexed for
  search but has no descriptions yet, it says that plainly instead of returning empty results.
- **When the media engine can't produce a frame, it tells you why.** The last unguarded step —
  encoding the picture — could still surface as a bare "Internal Server Error".

- **De-umming a long recording now works.** Asking the AI to cut the dead air out of
  anything past about seventeen minutes of speech removed nothing at all — the cuts were
  measured correctly and then discarded whole, because an internal limit on how much one
  step may change was counting the pauses your recording happens to contain. The same
  applied to organizing a media bin of more than ~200 clips. Both now count only the
  changes the AI chose to make.
- **Transcribing a video with no sound says so.** It used to answer with a page of ffmpeg
  version and build information, which told you nothing and told the AI less. It now says
  the file has no audio track and what to do instead.
- **When something goes wrong inside the media engine, you're told what.** Failures used
  to surface as a bare "Internal Server Error" — most often when the AI tried to look at a
  frame of your edit, which it does to check its own work. The real reason now reaches
  both you and the AI.
- **A rejected trim explains itself.** "trim_clip produces invalid source range" named the
  clip and nothing else; the AI would re-send the same request. It now states where the
  clip sits, what footage it plays, and which number is out of bounds — the confusion
  behind almost every one of these is timeline time used where source time was needed.

- **Captioning a video longer than about 45 seconds now works in Agent mode.** Asking the
  AI to add or restyle captions on anything longer was reporting "No edits were applied —
  N proposed changes couldn't be applied to the timeline" with nothing in the brackets
  where the reason should have been. The captions were being written correctly every time
  and then discarded by an internal limit on how much one step may change: a caption pass
  costs about three changes per line of speech, so a 50-second recording went past it and
  a three-minute one went far past it. The limit now counts the changes the AI chose to
  make rather than the ones your transcript dictates, and any step it does stop says why.

### Changed

- **The AI now spends its attention on your footage instead of on its own toolbox.** Every
  request used to carry the full description of all 87 editing tools — measured on a real
  run, that was 63% of everything the AI was reading, against 4.6% for the transcript,
  timeline and footage it was actually editing. It now starts with the tools every edit
  needs and picks up the specialised ones (captions, colour, audio, motion, tracking, stock)
  as the work calls for them. Requests are roughly **55% smaller**, so runs are cheaper and
  faster, and the AI is reading about your video rather than a menu.
- **The AI stops forgetting what it just looked at.** Its working notes were being trimmed
  to the last six steps regardless of how much room it had — so on a longer edit it would
  re-read the same transcript, or re-open the same caption catalogue, several turns later
  and pay for a whole extra round trip each time. Notes are now kept for as long as they
  fit the space available.

### Security

- **Cleared every high-severity dependency advisory the repository was carrying.** 58 of the
  59 open high-severity Dependabot alerts are closed by this change. The desktop runtime moves
  to **Electron 39.8.10** (from 32.x), which is the supported line and picks up every Chromium
  and V8 fix released since; the editor and desktop dev toolchains move to **Vite 6.4.3**, the
  marketing site to **Next.js 15.5.21**, the packaging toolchain to **electron-builder 26.15**,
  and the render engine to **Pillow 12.3**, which closes a run of image-decoder memory-safety
  bugs (out-of-bounds writes in the PSD and McIdas paths, decompression bombs in the FITS and
  JPEG2000 paths) that were reachable from any thumbnail or still the engine opens. Transitive
  packages with no direct owner — `brace-expansion`, `js-yaml`, `nanoid`, `fast-uri`,
  `ip-address`, `postcss`, `sharp`, `shell-quote` — are pinned to patched versions through
  workspace overrides.

  One alert stays open and cannot be closed by upgrading: `extract-zip` (GHSA-jmr9-qjv8-65gv)
  has no patched release. It reaches the tree only through the `electron` npm package, which
  uses it at install time to unpack the Electron binary it just downloaded from a checksum-
  verified URL. Nothing in it ships in the app, and it never touches user media. See
  `SECURITY.md`.

- **Closed the remaining `hono` advisories.** The Model Context Protocol SDK pulls in `hono`
  and `@hono/node-server` for its HTTP transport, and both were carrying open advisories
  (`hono` < 4.12.34, `@hono/node-server` < 1.19.15) that Dependabot could not fix on its own:
  they are transitive, so it had nothing to raise a pull request against and its security
  update runs failed instead. They now join the workspace-override list — `hono` at 4.13.5,
  `@hono/node-server` at 1.19.17 — the same mechanism used for the other ownerless transitive
  packages above.

### Added

- **The AI captions a whole video in one step.** Asking for captions used to make the
  assistant place every cue by hand, one call at a time — slow, and it kept mis-guessing
  where a phrase should break. It now uses the same caption generator the Captions panel
  has always used, so it segments the entire edit at once, skips speech you have cut, and
  never runs a caption across a cut. Asking it to fix captions after you re-edit is the
  same step: it re-derives them from the video as it stands now.

- **Emphasis can be a phrase, not just a word.** "Make *stop scrolling* pop" now works —
  the highlight covers both words. Previously only single words could be emphasised, and
  asking for a phrase was refused even when you clearly said it.

- **Export takes a custom video bitrate** when the quality tiers are not what you want. Leave it empty to follow the tier — the field shows you the number that tier is using.

- **Clip right-click does more:** trim the start or end to the playhead, set a speed, add a transition at the cut, or reveal the clip in the media bin.
- **The preview tells you when footage is being letterboxed or pillarboxed**, so a landscape shot in a vertical sequence is no longer a silent crop.
- **The AI sidebar shows what it knows:** the playhead and the decisions it remembers, with starter prompts drawn from your actual project instead of a fixed list. Context chips that cannot be removed no longer pretend they can.
- **A finished run says what changed** — operations grouped by what they did, with the change in programme length.

- **AI sidebar:** click an attached reference to see exactly what FramePilot measured from it, change what it should be used for, or analyze it again — and a reference that could not be read says why, right on the tile.

- **Export:** the progress line now says about how long is left, measured from the render's own pace, and the dialog keeps a per-project list of recent exports with a Reveal button for each.

- **Reference videos and images in the AI sidebar.** Attach a reference (📎 in the
  composer); it is copied into the project, analyzed once by the render engine (shot
  rhythm, tempo, speech share, look; image size, transparency, palette), given a role
  (style, pacing, caption style, color, brand logo, thumbnail, b-roll, character, design)
  from your words and the file, and its measured constraints are what the AI reads on
  every later turn — "make mine feel like this" works without re-attaching.
- **Quality-driven export.** The Export dialog offers resolution (480p–4K), frame rate,
  quality tier, codec (H.264/HEVC) and format (MP4/MOV); the frame follows the project's
  aspect ratio, resolution is capped at what the sources hold (with a clear note instead
  of a silent upscale), and the summary line states the exact file you get with a size
  estimate. Last-used settings persist per project. `/export` replaces `/export-reels`.
- **Hardware encoding** (VideoToolbox / NVENC / QSV when ffmpeg has them) with quality-
  mapped software presets otherwise; `FRAMEPILOT_HW_ENCODE=0` forces software.
- **Live export progress** — stage and percent from the render process — and cancellation
  that stops ffmpeg too.
- **The assistant can lay down a whole sequence in one move.** Building a montage meant one
  call per shot — sixty photos was sixty round trips, and a run could spend its whole budget
  placing clips instead of editing them. It can now place an entire sequence on a track in a
  single step. If one shot in the batch is wrong, it is told which one, so it fixes that shot
  and re-sends rather than starting over.

### Changed

- **The AI will now clear a track when you ask it to.** A safeguard added earlier
  refused any AI edit that would delete every clip on a track, on the theory that a run
  deciding to "start over" was always a mistake. It could not tell that apart from you
  genuinely asking for the track to be cleared, so legitimate requests came back as a
  refusal — and the AI then burned several turns trying to find a phrasing that would get
  through. The safeguard is gone. Clearing a track is now an ordinary edit: it applies,
  it shows in the timeline, and **undo restores it exactly**, the same as any other AI
  edit. The AI is still told the timeline is your work and to build on it rather than
  restart it — that guidance stays; only the hard refusal was removed. See ADR 0166.

- **Agent runs stop re-buying facts they already have.** The media-bin block used to vanish
  from the AI's context the moment every asset was on the timeline — taking the only
  statement of each source's DURATION with it — so a run would fetch the same one-asset
  list five times in three minutes. The bin now stays as a one-line-per-asset digest
  (~15 tokens for a single-asset project), and source duration is stated beside the file
  name and dimensions. Separately, looking at a rendered frame is no longer thrown away by
  edits that cannot change the picture: adding an empty track used to force a fresh render
  of the identical frame, once per track.

- **Export is much faster on high-resolution footage.** A 30-second 4K project now exports in about 11 seconds instead of 48 — FramePilot asks the decoder for exactly the size the frame needs instead of shrinking every frame afterwards. The progress bar is more honest about it too.

- **Settings:** the readiness panel no longer calls a provider "ready" just because a key is saved — it says "key saved" until that provider has actually answered a request, then reports when it last did.

- **Timeline:** the mouse wheel now scrolls along the timeline (Cmd/Ctrl+wheel still zooms), every track in the project shows as a row — including empty ones, so there is somewhere to drop music — and moving the playhead brings it back into view.

- **Desktop:** if the render engine stops unexpectedly, FramePilot now restarts it automatically (up to three times, with a short wait between) instead of failing every later render and analysis until the app is restarted.

- **Agent runs:** when the final self-check fails on something fixable, the agent now gets one bounded fix turn with the findings in front of it before the run is settled, instead of ending as failed.

- **AI tools:** `auto_emphasize_captions` no longer takes a `style` block (use `set_track_caption_style` for the design); `set_caption_style` points at `discover_caption_styles` instead of listing every template. About 960 fewer tokens on every agent request.

- Platform export presets (Reels, TikTok, Shorts, YouTube, Square) are gone from the
  engine, the CLI (`--resolution/--fps/--quality/--codec/--container`), the dialog and
  the docs.
- The AI agent asks the provider for the output room it reserves (a long tool batch is no
  longer cut off at the bridge's 8,192-token default), retries a cut-off reply with a
  "split the step" hint instead of verbatim, may look at a frame while applying edits,
  treats a smaller re-render of a frame as the same frame, and reads each source's file
  name, dimensions and orientation from a one-line-per-asset block instead of
  rediscovering them with tool calls.
- Tool descriptions the sidecar and MCP server show are generated from the TS registry
  (35 of 73 had drifted); a newer memory entry with the same title supersedes the older.
- Sources are decoded at the size the export needs instead of full resolution.
- **The editor's chrome got tighter and easier to read.** The timeline's tool row mixed
  two icon sizes in two different button sizes, which read as two toolbars welded
  together and stole ~12px of height from the timeline; it now uses one control size
  throughout, matching the library rail on the left. The track gutter has stopped
  spreading its five lane flags across dead space — the column is narrower and the
  flags sit next to the track they belong to. (`apps/web-editor`)

- **The export panel is a real panel now.** Its Export button used to be at the bottom
  of a single scrolling list, so a project with credited music pushed the button
  off-screen and you had to scroll a settings list to reach the thing you opened the
  panel for. The action bar is now pinned, and it carries the live status too — "Queued",
  "Rendering", "Saved to…" — so you can see how the export is going without scrolling.
  The options are grouped into Format, Audio, and Credits; Audio and a long credits list
  fold away, each saying what it's hiding, and the preset now states exactly what it
  will render (`1080 × 1920 · 30 fps · MP4 (H.264)`). (`apps/web-editor`)

- **History reads as a list of edits again.** When the assistant explains its plan the
  explanation can run to paragraphs, and printed in full it made every AI edit taller
  than the panel. Reasons now show three lines with a "More" to open them. Each filter
  says how many edits it will show, the header says where you are (`Step 3 of 12 · 9
  undone`), the current point is labelled rather than only dotted, and a filter that
  matches nothing says so instead of looking broken. (`apps/web-editor`)

### Fixed

- **The assistant no longer misses a file you just imported.** Searching the project's media
  during an AI run could answer from a snapshot taken before the run's own import: the
  result was remembered against a counter that only moves when clip timing changes, so
  adding an asset left it looking unchanged. The assistant would report that footage it had
  just brought in was not in the project. Media searches, rendered frames and colour
  measurements now always read the current project, and results are only remembered for
  questions about the source material itself — which nothing an edit does can change.

- **A long AI run can no longer quietly burn unlimited machine time.** The per-run ceiling
  on expensive analysis (minutes of audio transcribed, seconds of video decoding) was
  carried through the whole system and never actually counted, so it could not stop
  anything. It is now charged against what really ran: a run that reaches its ceiling gets
  a clear refusal naming the limit instead of another hour of processing, and a call that
  is refused never starts, so the time is not spent discovering it was unaffordable.

- **The prompt now tells the model the truth about what was left out.** When a request is
  too large to fit the model's window, FramePilot lists what it had to leave behind. If a
  reference file the editor attached was the thing dropped, the list said the editor's
  *pinned items* were missing instead — so the model was told the wrong thing was absent and
  could not compensate for the right one. Each omission is now named for what it is.

- **Captions no longer flash by too fast to read.** Generating captions on a normally-paced
  talking head produced cues that were on screen for a fraction of a second — one real
  recording got a caption reading "We" held for ten milliseconds, and 25 of its 63 captions
  were shorter than the half-second minimum. When speech is dense, the generator used to
  break a caption in two to reduce how much text arrives at once; but the two halves land
  back to back, so the first one gets no more time than before — and it kept breaking until
  every caption was a single word. It now keeps a dense caption whole when splitting it
  would leave a half nobody could read.

- **"Add captions" no longer fails outright on ordinary speech.** Two captions of that same
  recording were shorter than a single video frame, which the timeline cannot represent —
  and because captions are written as one change, one impossible caption threw away all of
  them. Asking for captions on a 50-second video silently produced none, four times in a
  row. Captions are now generated on the project's frame grid, so this cannot happen, and
  two captions the grid cannot tell apart become one instead of one becoming nothing.

- **The assistant no longer checks its work against a stale picture.** After a colour change,
  a punch-in or an effect, looking at a frame could return the picture from before the edit —
  so the assistant judged its own change against the frame it had just replaced.

- **A file you attach to a message now belongs to that message.** Attaching a reference and
  asking "make it feel like this" left the file sitting in the composer after you sent it,
  showed nothing in the message you had just sent, and then quietly attached it again to
  every later message in the conversation. Scroll back and there was no record of what the
  request had been about. An attachment now moves into the message when you send it: the
  message shows it, the composer clears, and re-sending is something you choose rather than
  something that happens. A reference you attach keeps applying to later turns — that part
  was right — and you can stop using one from the message it arrived on, without the record
  of having attached it disappearing.

- **Pasting a file into the chat now actually attaches it.** Dropping a file worked and the
  paperclip worked, but pasting produced a chip that looked identical and was never really
  attached — the file was never read and the assistant never saw it. Pasting several files
  also kept only the first. Both fixed, and all three ways of attaching now do the same thing.

- **Undoing an AI edit sticks.** Pressing undo on a change the assistant made looked like it
  worked, but if you made another edit within about two seconds the undo never reached disk —
  reopen the project and the change was back. Undo is the safety net now that AI edits apply
  as they land, so it now persists on its own rather than depending on a save that the next
  edit could cancel.

- **Removing a remembered preference no longer rolls back your own edits.** Dismissing one of
  the assistant's remembered notes, or undoing a run, could write your last few manual edits
  back out of the saved project — the timeline on screen was unchanged and the app said
  "Saved", so nothing looked wrong until you reopened the file.

- **An edit the app could not save now says so, and keeps saying so.** If a change was
  refused — usually because the assistant had just changed the same part of the timeline —
  the edit stayed on your screen but never reached disk, and the error indicator was cleared
  by the next successful save. The app now re-saves what you can actually see, and the
  warning stays up until it is resolved.

- **Saving a project is safe when something else is editing it too.** The desktop app and an
  external agent connected over MCP could write the same project file at the same time and
  publish a mix of the two. Each save is now written to its own temporary file and flushed to
  the disk before it replaces the real one, so a crash mid-save cannot leave an empty project
  behind either.

- **Importing two files with the same name keeps both.** Dragging in two folders that each
  held a `clip.mp4` produced two entries in the bin pointing at one file — the second import
  overwrote the first. Interrupted imports also left partial files behind forever; those are
  now cleaned up on the next import into that project.

- **Stock clips now know their own shape.** A downloaded stock clip arrived without its
  dimensions, so nothing could tell that a 16:9 clip in a vertical project was going to
  export with black bars — which is most stock footage.

- **When the assistant's edit is refused, it is told which part was refused.** Asking for
  captions builds one change per line of dialogue — over a hundred in a short video. If a
  single one of them was impossible, the whole batch came back with one sentence explaining
  the problem and no way to tell which line it was about. The assistant's only move was to
  ask again, unchanged, and it did: one captured run spent more than half its work re-sending
  the same rejected captions. A refusal now names the position of the change that caused it
  and what that change was, so the next attempt fixes the one line instead of repeating all
  of them.

- **The assistant stops re-sending an edit that has already been refused.** A captured run
  spent roughly ten of its eighteen model calls asking for captions four times and being
  told the same thing each time — and shipped almost nothing. Two things kept it there.
  Its record of what it had done listed only successes, because a change the validator
  refused inside the call was never written down at all, so nothing in the run's own
  memory said the attempt had ever been made. And nothing stopped a repeat: the run had
  no way to notice it was asking a question it had already been answered. Refused changes
  are now recorded with the reason they were refused, and a call that is turned down for a
  reason this run has already been given is stopped with an explanation of what to do
  instead — fix the cause, use a different tool, or move on. Only refusals the app can
  prove will repeat count: a dropped connection or a restarted engine is still retried,
  and any change that lands clears the slate.

- **"Remove the dead air" no longer gives up on a recording that is full of it.** Asking the
  assistant to cut dead air out of a 50-second talking head told it, twice, that there was
  none — while the recording held 10.6 seconds of it across 56 pauses. The measurement was
  only ever asked for pauses longer than half a second, this speaker's longest pause is 0.45
  seconds, and "none that long" was reported as "no dead air at all". The assistant believed
  it, raised the bar even higher, and dropped the request. It now measures every pause and
  tells you what it found: how many, how long the longest one is, and how much silence sits
  in the shorter gaps — so it can lower its own threshold and cut, instead of concluding your
  recording is already tight. The breathing room kept on each side of a cut also no longer
  counts against the length of the pause, which had quietly made the real threshold about a
  quarter of a second longer than the one asked for.

- **The engine's shutdown watchdog can now be called off.** The watchdog that stops a
  sidecar outliving the app that spawned it runs as a background thread whose last act is
  an immediate process exit, and nothing could cancel it once started. Anything that
  started one and moved on was left with a process exit scheduled against it — harmless in
  the app, where the watchdog running for the process's whole life is the point, but fatal
  anywhere the engine is started in-process and then kept running. It is now stoppable, and
  a stop during the shutdown grace hands control back rather than exiting underneath
  whoever asked for it. This was also the cause of a long-standing "flaky" engine test
  suite: a test started a real watchdog without stopping it, and roughly a minute later
  that thread terminated the whole test process, which surfaced as an unrelated render test
  failing in CI. (`engine/python/framepilot_engine/service.py`)

- **The assistant no longer offers to retry something that cannot work.** When a run stopped
  because an API key had hit its limit, the error still offered a Retry — which could only
  fail again until the key itself was sorted out. Failures that are genuinely temporary
  still offer it.

- **The preview now plays your music at the level it will actually export at.** When music
  is set to duck under your voice, the preview was playing it flat — loudest exactly where
  the finished video is quietest. That made a correctly-mixed video sound like the music
  was burying the narration, and led to the music being turned down for real to fix a
  problem that only existed in the monitor. Fades are honoured in the preview now too.

- **Beat-synced montages now cut on the beat, not on every loud moment.** Beat detection
  reports onsets — and music routinely puts loud events off the beat, so cuts were being
  snapped onto whichever transient happened to be nearest, including ones that were not
  beats at all. The engine now works out which onsets sit on the track's tempo and the
  editor cuts to those, fitting the grid's spacing as well as its position so it does not
  drift over a long track. On the reference material every cut now lands on a beat, where
  before roughly two in five were pulled off it.

- **The AI remembers where a preference came from and how long it should last.** A style
  you state outright, one inferred from your footage and one read off a reference you
  attached are no longer indistinguishable, and a preference can now be set to expire after
  a few turns instead of following the project forever. Contradicting an earlier instruction
  replaces it outright rather than leaving both for the AI to choose between.

- **The editor can be used from the keyboard at all.** Pressing Tab did not move focus
  anywhere — it moved the selection on the timeline instead, from the very first press,
  on every screen. Tab is now what it should always have been (it walks the controls);
  stepping through the cut moved to ⌥→ and ⌥←, which is on the shortcut list with
  everything else.
- **The timeline is one stop on the way round, not one per clip.** A 200-cut montage used
  to sit 200 tabs deep between the panel above it and the panel below. Tab now lands on the
  selected clip, and the clip's own controls open from there: Shift+F10 for its menu, F for
  the fades, D for the keyframe lanes.
- **A clip's fade handles respond to the arrow keys.** They looked and announced themselves
  like sliders and did nothing at all; the arrows moved the playhead instead.
- **The panels resize without a mouse.** The dividers between the rails, the monitor and the
  timeline take Tab, then the arrow keys (hold Shift to move faster, Home/End to go all the
  way). They are also easier to grab with a pointer — same hairline, wider target.
- **The right-click menu on a clip shows its keyboard shortcuts**, and every shortcut in the
  app is now shown with the keys your own platform uses. Windows and Linux were being told
  to press ⌘ and ⌥ about thirty times over.
- **The Blade tool's key is on the shortcut list.** The Tools group was missing from the `?`
  overlay and from Settings, so B was a shortcut nobody could discover.
- Right-click menus, the Export panel and the transition picker now give focus back to
  whatever opened them, and can be entered from the keyboard in the first place.
- Search fields in the command palette, the shortcut overlay, the transcript, the
  transcription panel and the AI history show a focus ring again — they cleared it and put
  nothing in its place, so the only way to tell where you were typing was to type.
- Tooltips close on Escape. A tooltip covering the thing underneath it could not be
  dismissed without moving the pointer.

- **A failed AI run says what went wrong in one sentence**, with the provider's own text kept behind "Show details" instead of thrown at you as the headline.
- Deleting a conversation now asks first — it is the one action in the sidebar that undo cannot take back.
- The video preview releases its decoded frames when it shuts down, and the render engine closes the ffmpeg pipes it was leaving open at the end of every export.

- **Removing dead air** no longer cuts inside a word when the silence detector mistakes a soft consonant or a breath for silence.

- **The assistant can compare tracks and still cut to the one it chose.** Ask for a
  beat-synced montage and the assistant will audition a few songs before picking the best —
  which is what you want it to do. It could only remember one of them, and not reliably the
  one it went with, so from then on every attempt to lay the pictures down was refused
  against a song that was not in your edit. One run analysed three tracks, placed the third,
  and then tried six times over half an hour to cut 61 hiking photos to it; it delivered a
  timeline with music and no pictures at all, and told you only that it had "stopped making
  progress". It now remembers every track it listened to, works out which one is actually
  under the picture, and cuts to that.
- **The assistant stops re-trying an edit that is being refused for the same reason.** A
  refused edit used to count as forward motion no matter how many times the same refusal came
  back, so a stuck run could keep going until it ran out of budget. An identical refusal now
  ends the attempt, and the assistant tells you what refused it instead of saying nothing
  could be found.
- **Edits that did not land no longer look like edits that did.** When something the
  assistant proposed is refused after the fact, the rows in the panel turn red instead of
  staying as green ticks describing clips that never reached your timeline. And a run that
  applied part of its work now says which part did not apply, rather than only mentioning it
  when nothing at all applied.
- **"There's no picture here" says which kind of nothing it found.** A timeline with music
  and no footage was reported as captions over black, naming text that was never placed. It
  now tells you it has sound and no picture — a different problem with a different fix.
- **The assistant can hear the music again — and see its own edit.** The render engine
  sandboxes every file it touches against a projects folder it learns from
  `FRAMEPILOT_PROJECTS_ROOT`, and the desktop app — which works that folder out for itself
  and defaults it to `~/Documents/FramePilot Projects` — never told the engine what it was.
  Unless you happened to have that variable exported in your shell, the engine started with
  no folder it was allowed to read, and every job that opens a media file died: beat
  detection, scene detection, silence analysis, transcription, single-frame previews, export
  rendering, and the perceptual review of a finished edit. What you saw was
  "Analysis failed (500): Internal Server Error" over and over, an assistant that could add a
  song but never cut to it, and runs that ended with an empty timeline. The app now hands the
  engine its folder on startup, in packaged builds and from source alike.

- **A misconfigured engine says what is wrong instead of "Internal Server Error".** When the
  engine has no projects folder, the routes that analyse or render an unsaved project used to
  fall back to whatever directory the engine process happened to be started in — which
  produced an unhandled crash and a bare 500 that named nothing. They now refuse with the
  same message the rest of the engine already gave: the setting that is missing, and its name.

- **One engine outage is reported once.** A run whose review engine was unreachable printed
  the identical "Review could not run" warning once per review, pushing the findings above it
  out of view. Repeats are collapsed into a single line carrying the count.

- **The timeline's overview strip is visible without clicking it.** The minimap under the
  timeline measured its own width only when you pressed on it, so until then it drew every
  clip at zero width and looked like an empty bar — you had to click a navigation aid to
  find out where you were before you could use it to go somewhere. It now measures on the
  first paint and tracks window and panel resizes. (`apps/web-editor`)

- **Downloading a lot of footage at once no longer takes the machine with it.** Building a
  montage means the assistant may fetch dozens of clips in a few minutes, and each one has
  preview media built for it. Nothing bounded how many of those ran together, so a big run
  could have a dozen 4K jobs going at once — peak memory grew with every extra clip
  (1.4 GB at six at once, 2.6 GB at twelve). They are now queued: memory stays flat
  (about 1 GB whether six or twelve arrive together) and the work finishes in about the
  same time, because the queue was never what made it slow.

- **Clips are no longer prepared twice.** The assistant fetches a turn's footage in
  parallel and then places it in order, and the second pass was re-doing the full
  preparation of files it had just prepared — seconds per clip, for nothing. It now reuses
  the first pass's work, and re-checks the files are still there before trusting it.

- **Indexing new footage no longer stalls everything else.** Each downloaded clip started
  its own background indexing job. Forty clips meant forty jobs queued behind each other,
  crowding out the rendering and preview work the same edit needed. They are now batched
  into one job per project, nothing is indexed twice, and quitting the app stops them.

- **Sourced footage previews from its small proxy again, instead of the raw 4K original.**
  Every clip the Stock panel or the assistant downloaded was stored as if FramePilot had
  never built a preview proxy, filmstrip, or waveform for it — even though it had, and the
  files were sitting on disk. So the editor previewed and scrubbed the untouched originals.
  On a montage of 55 sourced clips that is about **1.5 GB of 4K where 63 MB of proxies
  already existed** (a 184 MB source has a 4.5 MB proxy), which is enough to spike memory
  until the app has to be force-quit — reported on a 50+ clip music montage. Clips now keep
  what was derived for them: proxies for playback, filmstrips on the timeline, waveforms on
  audio. Exports were never affected; they always render from the original.
  (`apps/desktop/electron/media/stock-service.ts`,
  `apps/desktop/electron/media/music-service.ts`,
  `apps/desktop/electron/media/asset-media-client.ts`)

- **Vertical edits no longer arrive letterboxed without warning.** FramePilot renders a
  clip by fitting it inside the frame, so a landscape photo or video placed in a 9:16
  project shows black bars above and below unless you crop it. Nothing knew the shape of
  your footage, so nothing could tell you — the AI would place a whole reel of landscape
  photos in a vertical project and report it finished. Imported media now records its
  dimensions, the media list says which files will letterbox as placed, and the
  self-check fails the edit instead of quietly warning about it. Projects imported before
  this release keep working; their files simply have no recorded shape until you
  re-import them.

### Changed

- **Clips land on whole frames.** A clip placed by the assistant, dropped from the media bin,
  or added from stock is now snapped to the nearest frame boundary, the same as every other
  edit. Placements used to keep whatever fractional time they were given, which could put a
  cut a fraction of a frame away from where the render actually made it. Durations are
  preserved — a clip is moved onto the grid, not stretched or shortened.
- **The assistant is given a count of your media instead of the whole list.** Reading project
  state used to include every asset id, which the assistant usually already had from listing
  the media bin — on a 61-photo project it paid for that list twice in the same minute. It now
  gets totals by media type and is told to list the bin when it needs the ids. If you drive
  FramePilot from your own tools over MCP, `get_project_state` no longer returns `assets`; it
  returns `assetSummary` (`total`, `byKind`), and `list_assets` returns the full list as
  before.

- **Understanding your footage is roughly four times faster.** Preparing media used to
  happen one file at a time, and almost all of that time was spent waiting on the
  service doing the understanding rather than on your machine — 60 photos took over a
  minute and a half of waiting. Files are now prepared together: the same 60 photos take
  about half a minute, and less than that if you have set more than one embeddings key,
  which now share the work instead of taking turns. Nothing else changes — the same
  files, the same results, the same cost, and preparation still picks up exactly where it
  left off if you close the app. If you would rather it took its time, set
  `FRAMEPILOT_VISUAL_INDEX_CONCURRENCY=1`.
- **The AI can tell a half-read project from an empty one.** The footage map has always
  been usable before preparation finishes, but it never said how much of your project it
  had actually read, so the assistant could conclude there was nothing else to cut to. It
  now says "built from 12 of 61 assets prepared so far" while there is more to come.

### Fixed

- **The assistant reads your photo library instead of fetching it.** On a project of 61
  photos it was shown 24 of them and told to go and look up the rest, so it spent its last
  three steps paging descriptions back out of storage and stopped with 14 photos placed and
  nothing left to place them with. Two things were making that read expensive: the
  descriptions arrived with every sentence written twice (all 61 of them), and the summary
  the assistant sees was capped at 24 entries no matter how short they were. Both are
  fixed — a small library is now shown whole, and there is nothing to fetch.
- **A montage that stops a third of the way through no longer reports success.** Given 61
  photos and a 36-second track, the assistant could place ten photos over the first ten
  seconds, leave the rest of the song playing over black, and call the job finished. It
  now measures whether picture actually covers the whole video before it is allowed to
  stop, and keeps going if it does not. It also reads two things out of your brief that it
  used to miss entirely: a count written as photos, images or stills rather than clips
  ("use all 61 photos"), and a length written as a range ("20–35 seconds"). Both are now
  conditions the finished edit is held to.
- **The review no longer reports two black frames when a quarter of your video is black.**
  The check that looks at the start, middle and end of a video measured how dark each one
  was and then ignored the answer, so a video that ran out of picture halfway was only
  ever caught at the last cut. It now says which part of the video is black.
- **A finding that arrived after the run finished says so.** When the last edit's review
  came back too late for anything to be done about it, the assistant reported it as though
  it had tried and failed. It now tells you nothing was attempted, and that asking again
  will pick up from what the review found.
- **Reading a long timeline no longer costs a wasted step.** `get_timeline` now takes a
  start and end, the way reading the transcript already did — the assistant used to ask
  for a section, get an error, and try again.
- **A stale music track says it is stale.** Asking to add a track from a previous
  session's search results reported "the music provider is not responding, try again
  shortly". The provider was fine, and retrying could never work. It now says to search
  again.
- **When a file can't be prepared, you can now see which one and why.** Media
  intelligence used to report a clean "done" even when it had prepared nothing at all —
  the reasons existed for the length of one request and were then thrown away, so a
  project could be quietly unsearchable with nothing on screen to say so. Failures are
  now remembered per file, named in Settings → AI → Media intelligence, and offered a
  retry that only re-does the ones that failed. A run that stops making progress says
  "hasn't advanced since 14:32" instead of showing a progress badge forever, and a
  rejected key says it was rejected. There is still no manual indexing step.
- **The on-device embeddings note was wrong about what leaves your machine.** It said
  only the request leaves, never the media. Sampled frames are sent to NVIDIA to be
  embedded — your source files are not — and the wording now says so.

- **Projects made of photos are understood again.** Adding still images to a project
  left media intelligence stuck at "0 of 61 assets prepared" with no footage map, no
  matter how long you waited. Photos were being sent to TwelveLabs, whose index only
  takes video and audio, and the resulting error stopped preparation on the very first
  photo — so nothing behind it was ever prepared either. Photos are now understood on
  this machine (TwelveLabs still handles your video and audio when its key is set), one
  file a provider refuses no longer blocks the rest of the project, and a preparation
  run that has stopped now says so with the reason instead of showing a progress badge
  that never moves.

- **A montage that asked for 50 clips can no longer finish with one.** The check that
  compares the finished cut against the number you asked for was silently switched off by
  any brief containing a timing example like `0.50s` — it read the `50s` inside the decimal
  as a duration and threw away the requirement. A run that delivers far less than you asked
  for now says so instead of reporting success. (`packages/ai-sdk`)
- **Downloading a batch of stock clips is no longer one-at-a-time.** Eighteen clips took
  sixteen minutes because each download waited for the one before it. They now download
  together, and a transfer that hangs is given up on instead of holding everything else
  behind it. (`packages/ai-sdk`, `apps/desktop`)
- **The assistant stops hunting for more footage once it has plenty.** It could spend an
  entire session searching, re-reading its own results and never actually cutting. When it
  is holding footage it has not used yet, searching for more is turned off until something
  lands on the timeline. (`packages/ai-sdk`)
- **The assistant can see the stock clips it downloaded.** Footage it fetched itself was
  never added to the visual index, so every attempt to look at what was in a clip came back
  empty and it picked shots blind. (`packages/ai-sdk`, `apps/desktop`)
- **Stock searches match your project's shape.** A vertical project was being handed
  landscape footage by default. (`packages/ai-sdk`)
- **"Continue from here" keeps the brief.** Typing it started the assistant over as if it
  were a brand-new one-line request, discarding everything the original brief asked for.
  (`packages/ai-sdk`)
- **Music searches say what they actually searched for.** The library matches short
  phrases, so a long description of a mood quietly narrowed to its first two words — the
  assistant now knows that up front instead of discovering it ten searches in.
  (`packages/ai-sdk`)

### Changed

- **The assistant keeps more of what it finds in front of it.** It was clearing its own
  research after about two lookups regardless of how much room was actually free, then
  re-fetching the same results over and over. It now keeps as much as the model's context
  genuinely allows. (`packages/ai-sdk`)

- **Reopening a search result is no longer more expensive than the search was.** A stored
  result kept the provider's entire record — licence links, profile URLs, and six
  download-size descriptors per clip — so reopening three clips cost about 900 words of
  text the assistant cannot use for anything. It keeps what a shot is chosen and placed by
  and drops the rest. A captured run burned 547,000 words of context on this and still
  downloaded nothing. (`packages/ai-sdk`)
- **The stock-footage playbook can be found by a request that needs it.** Its description
  talked only about b-roll over narration, so an assistant asked for a montage built
  entirely from stock never opened the one page that explains how to download a clip.
  (`packages/ai-sdk`)
- **A run that reads back its own notes is no longer treated as stuck.** Only the two most
  recent tool results keep their full text, and a stock clip's download id exists nowhere
  else — so an assistant working through twenty searches has to reopen them one at a time,
  which is exactly what it is told to do. Every one of those steps was scored as making no
  progress, and the run was stopped for following its own instructions. Reopening a result
  it has not looked at before now counts; reopening the same one repeatedly still does not.
  (`packages/ai-sdk`)
- **The assistant downloads footage as it finds it, instead of trying to choose everything
  first.** Its guidance said "gather first, place second", which it read as "run every
  search before downloading anything" — and by then the ids it needed had scrolled away.
  (`packages/ai-sdk`)
- **Footage searches no longer cancel each other.** When the assistant looked for several
  different shots at once — which is how it gathers material for a montage — each search
  silently killed the one before it, so only the last of every batch survived. Three
  quarters of the searches in a captured run died this way, with no reason shown, and the
  assistant simply asked again. It now runs its searches side by side, and the Stock and
  Sounds panels behave exactly as they did. (`apps/desktop`)
- **A search that fails now says why.** Some failures came back completely blank — a red
  cross on the card and nothing else — which left the assistant no option but to repeat
  itself. Every failed search reports a reason now. (`apps/desktop`)
- **"This edit has picture" no longer passes on an edit with no picture in it.** A
  timeline holding only a music track counted the music as a visual clip, so the one check
  meant to catch a video with nothing to look at reported everything was fine. The same
  mistake asked the music track for a reframe. (`packages/ai-sdk`)
- **A pacing note is no longer mistaken for the length of your video.** A brief saying
  "0.3–0.6s per clip" was read as "the finished video is 0.6 seconds", and the assistant
  then reported itself failed for delivering three minutes. (`packages/ai-sdk`)
- **Every search now shows what it searched for.** Four stock searches all displayed as
  "Search stock" with no query, so you could not tell them apart — and neither could the
  assistant, which spent 30 of its 71 steps re-opening its own results to find out what
  was in them. (`packages/ai-sdk`)
- **The assistant no longer gives up part-way through a big build.** Asked for something
  that needs a lot of searching — "a fifty-clip beat-synced nature montage", say — it would
  search once, search again, be told it was going in circles, and stop without touching
  your timeline. Every search after the first was being counted as if it had found nothing,
  so a request that genuinely needs eighty searches ran out of rope on its second one.
  Searches now count for what they actually turn up, a search the provider rejects no
  longer poisons the retry, and the assistant is no longer accused of repeating itself for
  describing real work in plain words. (`packages/ai-sdk`)
- **A run that is told to stop looking and start editing can still fetch footage.** When
  the assistant was switched into "make the edit now" mode on an empty project, the stock
  and music searches were taken away — so it could place a clip only if it had already
  found one, and had no way to find one. It kept the shopping tools now. (`packages/ai-sdk`)
- **Long instructions are paid for once, not once per step.** A detailed brief was being
  re-sent to the model on every step of the run instead of riding in the cached part of the
  prompt. A ~2,700-word spec was billed four times over on a four-step run.
  (`packages/ai-sdk`)

### Changed

- **Captions derive far faster on long footage.** Mapping a transcript onto an edited
  timeline tested every word against every clip, so the cost grew with the two multiplied
  together — on an hour of footage with nine hundred cuts that was sixteen million
  comparisons, paid every time captions were derived or an edit was reviewed. It is a
  search now: the same result, ~80× less work. (`packages/editor-core`)

### Added

- **The assistant reads your whole recording, not the first two minutes of it.** Asked to
  find the strongest hook in a ten-minute take, it used to be shown about 25 of its 1,500
  spoken words — so it always found the hook near the start, because that was the only part
  it had ever seen. It now reads the whole transcript and sees the whole timeline: on a
  sixty-minute project, 100% of the clips and 100% of the dialogue instead of 2% and 7%.
  On footage genuinely too long to fit, what it reads is chosen by what you asked for —
  "tighten this" looks around your selection, "find the best moments" ranges across the
  entire recording — and anything left out is named, with the way to fetch it. It also
  budgets against the model you actually picked rather than one hardcoded size, which
  matters most on smaller local models that were previously being handed far more than they
  could hold. (`packages/ai-sdk`, `plan/context-management/`)

- **Cuts land on frames — yours as well as the assistant's.** Dragging or trimming a clip
  used to leave the cut at an arbitrary fraction of a frame, which is why a preview and an
  export could disagree about exactly where a cut was. Every edit now snaps to your
  project's frame grid, and the assistant can name and aim at a frame: it reports where each
  word starts and ends in frames, where each cut sits, and how long a transition the cut can
  actually carry. Undo is unaffected — it restores exactly what was there. (ADR 0146,
  `packages/editor-core`, `engine/python`)

- **The assistant checks its own cut like an editor, not just like a checklist.** Its
  self-review used to answer "is this the right length, the right shape, nothing missing" —
  never "is this a good cut". It now also looks for jump cuts, cuts that land in the middle
  of a word, dead air at the top or tail, transitions longer than the cut can hold, sound
  that slams on every cut with no J or L anywhere, and shot lengths so uniform they read as
  machine-cut. Two of those it can fix on its own; the rest it reports, and it says plainly
  which is which rather than promising a repair it cannot make. (`packages/ai-sdk`)

- **A session accumulates.** Ask a follow-up and the assistant starts from what the last run
  found about your footage instead of re-reading it, and it can now remember how you like
  your videos — pacing, caption style, brand style, audience, where you publish — when you
  tell it. Preferences live in the project file and are reversible like any other edit.
  (`packages/ai-sdk`, `apps/desktop`)

- **The assistant can set type, not just place it.** Text overlays it adds can now carry a
  size (as a share of the frame, so 18% is a headline that dominates and 8% is a caption),
  a colour, a background, an alignment, a wrap width and a position — and all of it renders
  exactly as the preview shows it. Previously it could only drop a default centred caption,
  which made "large typography, important words dominant" impossible to ask for. The same
  keys the Inspector writes are the keys it sets, so a card it makes is a card you can keep
  editing by hand. (`packages/ai-sdk`, `engine/python`, ADR 0144)

- **Semantic footage search can now run on your own machine.** FramePilot can find things by
  what they look like — "where does the whiteboard appear", "cut to the product shot" — but
  that needs a media-understanding key, and until now the only one you could enter was
  TwelveLabs, which sends your footage to a hosted service. Settings → AI → Media intelligence
  gains an **On-device embeddings key** field, so you can point FramePilot at your own NVIDIA
  key and have footage indexed and searched on your machine instead: only the embedding
  request leaves it, never the media. The panel now also names which backend is actually
  running, and says so plainly when both keys are set — TwelveLabs takes priority, so it
  tells you that rather than letting you assume your footage stayed local.
  (`apps/web-editor/src/components/SettingsDialog.tsx`)

- **Stock photos and video, without leaving the editor.** A new **Stock** tab searches Pexels
  for a shot you don't have and puts it straight on the timeline. Hover a video tile to preview
  it, then move your cursor across the tile to scrub through the clip — left edge to right edge
  is start to end — so you can reach the exact moment you're judging instead of waiting for a
  loop. FramePilot downloads the smallest version that still covers your project's resolution,
  which is usually the difference between a 24 MB file and a 400 MB one, and stores it with the
  project so it keeps working offline. Bring your own free Pexels key (Settings → AI → Stock
  media); only the words you type leave your machine. The AI agent can use it too, via
  "add an establishing shot of a city skyline". Note one deliberate limit: stock can't yet sit
  on top of existing footage, because the preview shows one picture layer at a time while the
  export composites them — so it's placed in empty stretches of the timeline, and the panel
  tells you when the playhead is occupied rather than producing a clip that would export
  differently from what you saw. (`apps/web-editor`, `apps/desktop`, `packages/ai-sdk`,
  `packages/editor-core`, ADR 0140, ADR 0141)
- **Your provider quota, where you can see it.** Settings shows how many Pexels requests you
  have left this month, when the window resets, and when FramePilot last saw those numbers. It
  never guesses: before your first search it says so plainly rather than showing a full bar, and
  because Pexels doesn't report its hourly limit, an hourly cutoff appears as its own line
  beside the monthly figures instead of contradicting them. (`apps/desktop`, `apps/web-editor`)
- **Credits now separates required from suggested.** A CC-BY music track has to be credited;
  a Pexels photo doesn't, but the photographer would like to be. The export dialog lists both,
  each with its own one-click copy, so the badge that means "you must" keeps meaning it.
  (`apps/web-editor/src/components/CreditsSection.tsx`)

- **The AI can now really track a subject — through an installed CV pack.** Asking the agent to
  follow a subject used to fall back to interpolating whatever mask motion you drew by hand, and
  face/object detection answered "unavailable". There is now a real path: with the Tracking Lite
  pack installed, `track_subject_automatically` measures your footage in the isolated pack worker
  (point, region, or plane follow), and the measured motion lands on your mask as the same
  reversible, undoable tracked effect as manual tracking — with the exact pack version recorded on
  the edit. The mask you draw still supplies the region; the AI cannot invent coordinates. When
  the pack is missing, the track is too unreliable, or no clip is selected, it says so instead of
  producing a plausible-looking fake.

- **The AI can see who and what is on screen.** `detect_subjects` runs the Subject Intelligence
  pack (YuNet faces, YOLOX-S people and objects) over a selected clip and returns frame-indexed,
  confidence-scored boxes as evidence for claims like "the presenter is alone". Detection is
  read-only evidence: it never becomes geometry an edit can claim.

- **Masks can follow a measured silhouette.** With the Subject Intelligence pack installed,
  segmentation runs inside your drawn mask and the mask follows each frame's measured silhouette
  bounds — through the same validated, reversible patch as every other tracking path.

- **You can measure-and-follow from the editor itself.** The Inspector's Mask tab now offers
  Measure-and-follow actions with live progress and cancellation, applying results through the
  normal checked pipeline (undo included). And when any of this needs a pack that is not
  installed — from the editor or from an AI tool card — the exact signed install offer appears
  inline: size, licenses, and the promise that media never leaves the machine, with nothing
  downloading until you approve it.

- **A dev-only way to run Capability Pack workers before signed catalogs exist.**
  `framepilot-pack register-local` registers a locally built worker into the desktop pack store,
  gated behind `FRAMEPILOT_DEV_PACK_REGISTRATION=1` and running the same isolated health check a
  signed install would. Failed health checks register nothing; digests are computed from actual
  payload content. Never available in packaged builds.

- **Find background music without leaving the app.** A new **Sounds** tab in the left rail
  searches over a million openly licensed tracks — search by mood or instrument ("calm piano",
  "driving synth"), press play to hear one, and Add drops it on its own music track. No account
  and no API key: it works the moment you open it. Every track is cleared for monetized video;
  the ones that ask you to credit the artist say so on the row, and FramePilot remembers the
  credit for you. Downloaded tracks become ordinary project files, so the project still opens
  and exports offline. You can also just ask: **"add calm background music under the voice"**
  in Agent mode searches, picks, places and ducks it under your dialogue in one go.
  Every track you can see is one you can freely duck, trim and publish: no-derivatives
  (CC BY-ND) tracks are filtered out along with non-commercial ones, because ducking a bed
  under narration is arguably a derivative work and that is not a question you should have to
  answer. (`apps/desktop`, `apps/web-editor`, `packages/ai-sdk`, ADR 0138, ADR 0139 — see
  [the guide](docs/guides/music-sourcing.md))

- **Your project remembers which tracks need crediting.** Music you add from a provider now
  carries its licence with it — who made it, under what terms, and the exact line to credit
  them with. Open Export and there is a **Credits** section listing every track in the project
  that requires a credit, with one button that copies them all ready to paste into a video
  description. If nothing needs crediting, it says so, so you do not have to go and check. A
  badge in a search panel cannot help you weeks later when you actually publish; this can.
  (`packages/timeline-schema`, `apps/web-editor`, schema v20, ADR 0138)

### Fixed

- **The assistant can gather several stock clips again instead of failing on all but the
  first.** Asked to build a reel, it would download one clip, then be turned away from every
  clip after it with "there is already picture on the timeline" — four instant refusals in a
  row, against footage it had just added itself. Collecting candidates into your media bin
  before deciding their order is supposed to be free of any timeline check, because nothing
  is being placed yet; on the desktop app that check was running anyway, against a position
  nobody had asked for. It no longer is, so a reel can be built from a bank of clips the way
  it was meant to be.

- **"Pick an empty stretch" now says which stretch.** When stock media genuinely can't go
  where you asked — it still can't sit on top of existing footage, because the preview shows
  one picture layer at a time while the export layers them — the message names the first
  moment long enough to hold the clip. The Stock panel says where to move the playhead to,
  and the assistant gets a timecode it can use directly rather than guessing again at the
  spot it was just refused. (ADR 0145)

- **The assistant can put footage in your video again, at any point in the edit.** Ask for a
  reel on an empty project and it would search a stock library, find eighty usable clips,
  and deliver thirty seconds of text on a black screen. Two separate rules were closing the
  door: once the assistant had made its first edit it was cut off from anything that reads
  new information — and "download this clip" had been filed as reading — while the recovery
  mode that exists to make a circling run *act* refused the one call that acts, and told it
  the download it had never made was already done. Shopping for material is now its own kind
  of work, open for the whole run. When a tool genuinely is unavailable for a turn, the
  reason says so instead of claiming the result is already in hand.
  (`packages/ai-sdk`, ADR 0143)

- **Text you animate actually animates.** A zoom on a text card was accepted, applied, kept
  in your undo history and reported as done — and the renderer threw it away, in the preview
  and in the export. Fifteen animated cards came out as fifteen still ones. Text now carries
  its motion. Captions, whose movement comes from the caption style instead, say so rather
  than accepting a zoom that would do nothing. (`engine/python`, `packages/ai-sdk`, ADR 0144)

- **A video with no picture in it is called what it is.** A reel made only of text over an
  empty video track passed every check, and the length check confirmed it was exactly thirty
  seconds — of nothing. There is now a check for whether the edit has any picture at all, the
  length reports how much of it is picture or sound, and the visual review says "every
  sampled moment is black, there is no picture under your overlays" once, instead of
  reporting fifteen broken cuts that were not broken. (`packages/ai-sdk`, ADR 0144)

- **Music search finds something when you describe a mood.** "Dark cinematic tension build
  with beat drop" reliably found nothing, because the library matches keywords, not
  sentences. FramePilot now retries with the strongest words in your phrase and tells you
  which ones worked. (`apps/desktop/electron/media/music-service.ts`)

- **Stopping a run still tells you what it did.** The edits an assistant applied before you
  hit stop stay on your timeline — but the summary of them was suppressed, so the last thing
  you saw was a technical warning about a timeline you had no account of. You now get the
  receipt, saying plainly what landed and that it can be undone. (`packages/ai-sdk`)

- **A project you just named is saved right away, so it is there when you come back.** Creating
  a project only put it on screen — nothing was written until you imported footage or made a
  timeline edit, because saving was triggered by *changes*. Name a project, look away, and it
  was in no Recent projects list and in no folder: it looked like the name had never been
  taken. Creating a project now writes it immediately, and its name stays in step with the
  recents list when you rename it later. Two projects sharing a name no longer share a file
  either — a second "Wedding" used to quietly overwrite the first one.
  (`apps/web-editor/src/App.tsx`, `apps/web-editor/src/editor/project.ts`,
  `apps/desktop/electron/main.ts`)

- **The assistant can no longer tell you it made an edit that never reached your project.**
  When FramePilot's desktop app writes an agent edit, it re-checks it against the project you
  actually have open, and can refuse it — you switched projects mid-run, the timeline moved
  under it, or the edit points at media that is not on your disk. That refusal used to be
  something only the card on screen knew about: the run itself carried on believing the edit
  had landed, listed it among the work it had already done, and never went back for it. Now
  the run is told, undoes the work it thought it had, tells you what happened **in the host's
  own words instead of one all-purpose sentence**, and the "Couldn't apply" note names the
  real reason — so "reopen that project" no longer looks like "try again", which could not
  have worked. (`packages/ai-sdk`, `apps/desktop`, `apps/web-editor`)

- **A run against a project you do not have open is refused up front, not after it has spent
  your stock-library quota.** The check that decides whether an edit can be written used to
  happen only when the first edit arrived — minutes and a dozen metered searches later. It now
  runs before the assistant makes a single request, and says which project the app is on.
  (`apps/desktop/electron/ai/commit-target.ts`)

- **The assistant stops inventing filenames for stock clips.** Search results were dropped
  from its short-term memory after a couple of turns, with an offer to "re-read if needed" it
  could not take up — a stock search is a paid request to an outside library, not something
  free to repeat. Left holding no real reference, it guessed a filename and put a broken clip
  in your bin, with a green checkmark next to it. Results are now kept for the whole run and
  the assistant is told exactly how to get them back, a made-up path is refused outright with
  a pointer to the right tool, and the desktop app checks the file is really there before
  writing anything. (`packages/ai-sdk`, `apps/desktop`)

- **Gathering stock clips before you commit to an order.** `add_stock` always dropped a clip
  straight onto the timeline, so the second clip of any comparison collided with the first and
  was refused — there was no way to pull three candidates in and then decide. Ask for one
  without a position and it now simply lands in your media bin. (`packages/editor-core`,
  `packages/ai-sdk`)

- **A run that leaves part of its plan undone says so.** If FramePilot showed you a seven-step
  plan and finished four of them, the summary said "Applied N edits" and nothing about the
  three you were promised. It now names what was left. (`packages/ai-sdk`)

- **FramePilot says what it cannot do, instead of quietly leaving it out.** Ask for a reel with
  a voiceover and whoosh transitions and you would have got a silent, effect-less cut with no
  mention of either — there is no text-to-speech here, and the stock libraries cover music and
  footage but not sound effects. The assistant now tells you which parts it cannot produce, and
  what to do instead (record or import the track and it will cut, time, and caption it like any
  other audio). (`packages/ai-sdk/src/acceptance.ts`)

- **The assistant's questions — and the answers you gave them — are readable now.** When
  FramePilot asks you something mid-run, the choices used to be three paragraphs of prose with
  nothing to click on but the words themselves. They are now proper rows with a radio mark, a
  hover target, and the consequence line under each label, with your own free-text answer in
  the same card and one clearly separated footer for Send and for Dismiss. Afterwards, the
  question and the answer you gave stay **visible on the row where it happened** — before, you
  had to expand each block in turn, and what you found inside was the raw `{ question, answer }`
  payload rather than the answer in your own words.
  (`apps/web-editor/src/components/ai/EventNode.tsx`)

- **Dismissing a question stops the run — including its spinner.** "Dismiss and stop" ends the
  run, but the step it belonged to was never told, so it kept spinning with its elapsed counter
  climbing minutes after everything had stopped, and it kept offering a reply box that reached
  nothing. Any step still marked live when no run is in flight — a dismissed question, a call cut
  short by an abort, a run the app closed around — now settles as stopped, and says whether you
  answered it, dismissed it, or never got the chance.
  (`apps/web-editor/src/components/ai/EventNode.tsx`, `apps/web-editor/src/components/ai/AiSidebar.tsx`)

- **Asking a question can no longer add music or stock footage to your timeline.** When you ask
  the assistant something rather than telling it to make an edit, it runs on a read-only
  surface — it can look at your project but not change it. Two tools were escaping that:
  `add_music` and `add_stock` were classed as lookups rather than edits, so a question could
  end with a track downloaded and a clip placed. They are now treated as the edits they are,
  which also stops a repeated placement being served from cache as though it had just
  happened. Searching for music and stock still works while you are asking questions —
  looking costs nothing and changes nothing; only placing is held back for edit mode.
  (`packages/ai-sdk/src/tool-contract.ts`)

- **A download you started keeps going — and keeps showing — when you switch tabs.** Queuing a
  40 MB clip and going back to the timeline is the normal thing to do, but coming back to the
  Sounds or Stock tab used to show an idle row: no progress bar, no Cancel, and an Add button
  that would happily start the same download a second time. The file was still arriving the
  whole time; only the panel had forgotten. Progress, Cancel and the "already downloading" guard
  now survive leaving the tab, and a download that fails while you are away tells you so when
  you come back instead of vanishing. (`apps/web-editor`)

- **Auditioning two tracks quickly no longer leaves the first one playing.** Clicking play on one
  track and then another before the first had loaded could end with both audible at once and the
  first unreachable by the stop button. Only the track you asked for last plays now.
  (`apps/web-editor/src/components/SoundsPanel.tsx`)

- **Stock results stop being replaced by the search you already moved on from.** A slow query
  landing after a faster later one could swap the grid back to results you had abandoned, or
  raise its error over results that were fine. Only the newest search writes to the grid.
  (`apps/web-editor/src/components/StockPanel.tsx`)

- **The AI is told what is in your footage; it decides what to do about it.** It used to be
  handed a ranked list of moves worked out in code — every highlight got "a push-in makes it
  land", a chapter whose title contained a word like "reveal" got another, a long quiet
  stretch got a speed ramp — and its job was to pick from that list. Five suggestions would
  come back with one reason between them, and the scores looked enough like evidence that the
  AI stopped forming its own view.

  Now it gets the facts instead: how long a chapter runs and how many highlights sit inside
  it, which gaps are long enough to notice, where the picture changes, which words were
  emphasised — and it chooses the cut, the reframe, the zoom or the nothing-at-all itself. It
  also now says which of those facts came from actually reading your footage and which were
  its own assumption, so a guess can no longer be presented to you as a finding.

- **Cutting to music is your call, not the app's.** If the AI had so much as analysed a track,
  every cut was forced onto the nearest detected beat — so a request for cuts on visual action
  ("ready to beat-sync once I add music") had its rhythm quietly replaced, and cuts sitting a
  tenth of a second off a beat were refused outright. Cuts that are nearly on a beat are still
  snapped exactly onto it for you; a cut you meant to sit off the beat now stands, and you are
  told how far off it is. Hard quantising happens only when the AI is deliberately syncing to
  the track.

- **"Do this to every clip" is now something the app can check.** A brief asking for every
  clip to be reframed, graded and given a subtle zoom could be answered with one clip done and
  the job reported as complete, because the only things being checked were the total length
  and the number of shots. Those per-clip requests are now checked across the whole cut, and
  you are told the shortfall — "the grade is on 1 of 47 clips" — instead of "all checks
  passed".

- **Black bars no longer slip through.** Nothing checked whether your clips actually fill the
  frame, so a vertical edit could ship with most shots letterboxed. Now a cut where some shots
  are reframed and others are not is flagged with the clips that were missed, and the AI can
  see at a glance which clips still need it.

- **When the AI cannot make the file you asked for, it says so.** A brief ending "one final
  rendered MP4" would finish with edits on the timeline, no file, and no mention of it —
  rendering isn't something the AI panel can do. It now tells you once, plainly, and points at
  the Export dialog.

- **The AI starts a job knowing what your project already knows.** In the browser it began
  every job blind: no footage map, no note of what was learned last session, no record of what
  you had already told it. Asked to choose moments "from the footage map", it had none, never
  fetched one, and described chapters it had made up. It now reads all three before it starts,
  as the desktop app already did.

- **Transitions no longer flash black at every cut.** A cross dissolve dissolved up from
  black instead of out of the shot before it; a whip pan whipped in over black; a wipe wiped
  in from nothing. It happened at every cut, in the monitor and in the exported file, because
  the shot being left had already ended by the time the next one started easing in and there
  was nothing underneath it.

  A transition now reveals the shot it is coming from, as it should: the outgoing shot keeps
  playing under the ramp (or holds its last frame, when it has been cut right to the end of
  its source). Nothing about your timeline changes — the same cuts, the same transitions, just
  the picture that belongs under them.

- **Cropped clips fill the frame in the monitor, the way they always did on export.** A
  vertical crop of horizontal footage showed as a small picture floating in a lot of black
  while the exported video was full-bleed. The monitor was showing you something worse than
  what you would get, which is the wrong way round — and if you (or the AI) "fixed" it by
  zooming in, the export ended up over-zoomed for real. The monitor now fills the frame
  exactly as the render does.

- **A dropped reply no longer throws away the whole job.** When the AI's provider dropped a
  request — an empty response, or a reply cut off mid-sentence — the run ended there, often
  after minutes of work, and told you it was "retryable" without retrying anything. Worse, a
  cut-off sentence was published as the AI's final word on your video. It now retries the
  step once, and if the reply is still cut short it says so plainly instead of leaving you a
  fragment.

- **The AI can be held to what you actually asked for.** Ask for "a 30 second reel from at
  least 20 moments" and it now records both as conditions and checks them against the finished
  cut, instead of treating your whole sentence as one unmeasurable goal — which is how a
  request for twenty moments could finish, reported as a success, with eight. Taste is
  deliberately left out of that: "make it nice" is still the AI's judgement to exercise, not
  something the app pretends to measure.

- **The AI stops being told to fix the same thing forever — and stops claiming a clean run
  when it is not.** Its own visual review kept reporting one defect it had no way to fix, and
  the app kept instructing it to fix that defect, turn after turn, until the job ran out. A
  problem now gets one correction attempt; after that you are told plainly that it is still
  there and that the run is not going to keep retrying. And "all checks passed" no longer
  appears while the visual review is still holding an unresolved problem.

- **It stops asking you the same question twice — and stops undoing what you already
  answered.** When the AI asked how the picture should sit in a vertical frame and you chose
  full-bleed, the next run knew nothing about it and rebuilt the whole cut with no crop at all.
  What you tell a job is now remembered with the project, so later jobs read it back.

- **It says when a cut was chosen blind.** If it assembles a montage without reading anything
  about what is actually in your footage, it now tells you so — and what to ask for if you want
  the selection grounded in content — instead of describing timings it guessed as though they
  came from a real look at the material.

- **Footage understanding works again — and reading a clip is now something you can actually
  do.** New footage never got read at all: the very first time a project prepared its
  understanding, the provider rejected the request outright (the generative model it asked for
  has been retired for this step), so nothing was ever prepared. Footage understanding then
  told you your clip "is not indexed yet" and pointed you at the media bin — which has no such
  action — while Rebuild kept re-asking for a map that could never exist. Nothing showed
  progress because nothing was running.

  Preparation now uses the provider's current models, so it goes through. Understanding is
  read straight from your footage rather than requiring it to be filed against a search index
  first, which is also what makes clips prepared in earlier versions readable without paying
  to re-upload them. And when a clip hasn't been read, the panel offers a **Read this footage**
  button that does it, streams its progress while it runs, and says plainly what went wrong
  when it can't — a wrong key, no remaining credit, no connection — instead of leaving you at a
  dead end.

- **The AI no longer talks to you about its own bookkeeping.** On longer jobs it had started
  opening its replies with things like *"I'll continue from the interpret stage"* or *"I'll
  continue from where the run left off"* — a status report on its internal state machine,
  which is not something you asked for and not something that means anything to an editor.
  The same sentence was also saved as the reason on the edit it made, so it reappeared every
  time you reviewed that change in the history.

  It now writes about your video and nothing else. The internal notes it keeps between steps
  are explicitly marked private to it, and the app enforces the same rule independently, so
  the sentence cannot reach you even if the AI forgets — on a normal run, a cancelled one, a
  retried one, or one that fails partway.

- **The AI stops redoing work it has already done.** In one caption job it applied your
  emphasis seven times over and still believed it had never managed it once — so it kept
  trying, kept looking, and finished without telling you the job was done. Two of its own
  notes were misleading it. Emphasising words and restyling a caption track were being
  written into its history under the same description, so it could not tell the two apart;
  and when it re-made a change that was already on your timeline, it recorded that as a
  *failure* and went looking for a cause to fix. Neither is true any more: each action is
  now recorded as the thing it actually was, and work already in place is reported as done
  rather than broken.

- **The summary at the end of an AI edit is readable again.** It had been listing every
  change as `Set track caption style:` — the same line eight times over, each one trailing a
  colon and then nothing, with no mention of which track was touched. It now names what was
  changed and where, and says each thing once with a count instead of repeating itself. It
  also no longer claims changes "did not validate" when they validated fine and were simply
  already in place.

- **The AI stops telling itself your whole request has passed.** Its internal check confirms
  the timeline is consistent — it cannot know whether the effects you asked for were added.
  It had been recording that check against your request word-for-word, so a job with half the
  work missing still read as passed. The check is now labelled for what it actually covers.

- **Cuts made to music actually land on the beat.** When you ask the AI to cut to a track, it
  analyses the music and gets the exact position of every beat — but nothing was checking its
  cuts against them, so a cut could sit just off and the montage would feel loose for no
  visible reason. Now, whenever it has measured the music, a cut that is very slightly off is
  moved onto the beat for you, and one that is badly off is refused with the nearest real beat
  named so it can correct itself. There is no setting for this: the AI decides whether the
  music matters, and if it does, the timing is guaranteed. Edits where it never looked at the
  music are unaffected.

### Security

- **Closed a critical test-runner vulnerability (CVE-2026-47429).** The Vitest
  dev dependency used across every workspace package allowed arbitrary file
  read and execution while its UI server was listening. Upgraded to ≥ 3.2.6 in
  all packages, plus two test-harness timing fixes the new runner requires
  (byte-exact font comparison) and CI-sized budgets for the parse-budget stress
  test that ran ~42s under coverage on the 2-vCPU runner.
- **Closed a critical dependency vulnerability in `tar` (CVE-2026-59873).**
  A build-tooling transitive dependency could be crashed while unpacking
  hostile archives. All consumers now resolve to tar ≥ 7.5.19 via a pnpm
  override; packaging and rebuild flows are unaffected.
- **Hardened every external-binary launch against argument injection.**
  ffmpeg, ffprobe and whisper-cli invocations now pass through one audited
  validation gate before anything executes: arguments must be plain strings,
  NUL bytes are rejected outright, the binary itself can never be
  option-shaped, and dash-leading operand paths are defused. Values that reach
  these commands ultimately come from user or agent input, so a hostile value
  can no longer be shaped into an option of the target binary.

### Changed

- **Sounds and Stock open with something in them.** Both panels used to greet you with an empty
  list and a line telling you to type — which reads as a broken tab, and asks you to name a
  track or a shot before you have heard or seen one. They now load straight away: Sounds lists
  openly-licensed music you can audition, and Stock shows the Pexels curated photo feed or its
  most-watched video. Typing still searches, exactly as before. Both panels also got their space
  back — search, the Photos/Video filter and the Pexels credit share one row, and everything
  below it is results. Stock tiles are one uniform size now, which fixes portrait shots
  colliding with the row beneath them. If Stock has no Pexels key yet it keeps saying so, with
  the link to Settings, instead of pretending to be empty — and if a panel cannot reach the
  provider at all, it now says that too rather than sitting on its loading skeleton forever.
  (`apps/web-editor`, `packages/ai-sdk`)
- **Captions on a fast-cut video can be checked again.** Asked to improve the captions on a
  20-second montage, the AI would read the footage, think it through, and then change
  nothing. The caption checker was the reason: it treated every *picture* cut as a place a
  caption must not cross. On a montage with a shot every half-second that is impossible to
  satisfy — there is nowhere to put a caption, and even a single word fails — so the AI
  correctly refused to make an edit it could not get right. It also called all 40 captions
  "out of date" simply because the project had been edited since, even though every one of
  them was still perfectly in time.

  A caption may now sit over as many shots as you like. It is only flagged when it would
  bridge a genuine break in the **speech** — two pieces of audio that were never spoken in
  one breath — which is the thing a viewer actually notices. And a caption is called out of
  date when it has really drifted off its words, not because you graded a clip afterwards.
  What used to be 68 confusing warnings is now a short, readable list you can act on.

- **The AI remembers more of what it read.** Sixteen of its inspection tools handed back a
  raw, mid-sentence slice of data, so a moment later the AI only "remembered" a fragment of
  gibberish — including, in one case, the result of its own caption check. It then went
  looking for answers it had already been given. Those tools now report their findings in
  plain terms (how many silent gaps and how long, where every cut is, which effects and
  transitions exist, what a check found and what is wrong), and a new safeguard means a tool
  can no longer be added without one.

  Reading the transcript of an edited timeline is also half the size it was and comes back in
  one go instead of four, so the AI spends its turns editing rather than re-fetching.

- **Exporting an AI conversation now gives you the whole run.** The Markdown export used to
  keep only the messages, so everything that explains an outcome — the thinking, each tool
  call with its arguments and raw result, every proposed edit with its operations and
  validation issues, run status changes, cost, and the resume checkpoint — was dropped from
  the file you shared. It now writes the complete transcript, turn by turn, with nothing
  from the log left out. You can also **copy** it: the conversation you are looking at has
  "Copy transcript" and "Export transcript" in the sidebar's ⋯ menu, and every row in the
  history drawer now offers "Copy Markdown" next to "Export Markdown".

- **FramePilot now has one AI editing runtime.** Requests that needed analysis before they
  could edit — "cut this to the music", "build a montage from the best shots" — used to run
  through a separate planning engine with its own understanding, planning and execution steps.
  Everything now runs through the agent you already watch work: it looks at the footage,
  detects the beats or scenes it needs, and makes the edit, all in one visible run. In
  practice that means those edits gain what the agent already had and the old path never did:
  you can steer them mid-run, undo the whole run as one action, and pick them back up after a
  crash or a restart. Cancelling stops them immediately with nothing half-applied. Beat-synced
  cuts land on exactly the same detected onsets as before. (ADR 0126,
  `plan/FRAMEPILOT-95-CONVERGENCE-ROADMAP.md` Phase 1)

### Fixed

- **Calling the real Claude API through a self-hosted bridge no longer fails outright.**
  Two of the AI's tool descriptions (`map_time` and the professional audio mixer) told the
  model "pick exactly one of these shapes" in a way Anthropic's own Messages API refuses
  to accept from any tool — a call through a bridge that forwards straight to Claude's real
  API came back `input_schema does not support oneOf, allOf, or anyOf`. Both tools now
  describe the same rule in plain language instead, and nothing about what they actually
  accept or reject changed. A standing check now catches any future tool that makes the
  same mistake.

- **Asking the AI to restyle your captions no longer sends it in circles.** "Use a different
  caption style and emphasize the captions" could end a run with nothing applied: the read
  that reports the style your captions already use summarised it as a track and clip count,
  dropping the style itself, so two turns later the run had forgotten the one answer it
  needed and went looking for it again. Reads that carry caption information now keep it —
  the template a track uses and how it accents words, a clip's cue and any per-cue override,
  every mapped word with its timing, and the full template catalog listed by family. The
  catalog is also fully reachable now: 51 templates existed but no single request could
  return more than 45, and the default returned 20, so the style actually applied to your
  project could sit past the cut where the AI could neither name it nor pick something
  different.
- **Looking something back up mid-run now answers the question that was asked.** A query
  had to appear word-for-word inside a single record to match, so a perfectly sensible
  search for several terms at once came back "no match" even when every one of them was
  there. Queries now match on any of their words, with an exact phrase ranked first. And
  nothing is unreachable any more: a stored result larger than the recall budget used to
  hand back the same opening section however many times it was asked for, with no way to
  read on. It now says where it stopped and can be resumed from there.
- **"Continue" no longer costs the AI its goal.** Typing just "continue" (or "contine")
  made that word the run's objective, its success criterion, and the thing its own
  verification checked — so the run both forgot what it was doing and could only report
  itself inconclusive. A message that only asks it to keep going now resolves to the
  request underneath it, and what you actually typed is still kept verbatim. Its first
  reading of a request is also no longer permanent: it can be refined by a proper
  interpretation instead of being locked in before the run has looked at anything.
- **The AI can now see where each clip starts inside its footage.** Ask it to re-cut a
  montage so the clips don't all begin at the head of the take, and it used to circle: the
  reads that report each clip's in-point out of the original file were being cut off after
  about four clips out of forty, with nothing to say the rest was missing. It now receives
  every clip's timeline span *and* its source in/out, and on a long timeline it is told how
  to page through the rest. Looking something back up mid-run (`recall_evidence`) can now
  narrow to the clip you name instead of handing back the same truncated head.
- **The AI is no longer told to use tools it does not have.** A run driven by a model that
  cannot look at pictures was still being advised to "look at a frame", and two of the
  editing playbooks listed a background indexing tool the AI can never call. Both are gone,
  and a test now fails if any playbook advertises a tool the model cannot actually select.
- **Errors in the AI panel look like errors, and line up.** A failed run's notice had lost
  its red edge entirely, its Retry and Show details buttons sat out of line with the message
  they belong to, and opening "Show details" squeezed the detail text into a narrow column
  beside the message instead of laying it out underneath. Notices without an icon — plain
  informational ones — also started 20px to the left of every warning and error above them.
  All four came from three stylesheets describing the same card and disagreeing; one owns it
  now.
- **Assistant replies no longer waste a third of the panel on indentation.** Bulleted and
  numbered lists in the AI's replies were falling back to the browser's own spacing: a 40px
  indent in a 300px-wide panel, with markers sitting well outside the text column, and gaps
  between paragraphs half again wider than they needed to be.
- **One on/off control across the app.** "Keep inside safe area" in the caption panel was a
  bare browser checkbox; it is now the same switch as "Plan first" and every Settings row.
  Caption row selection uses the app's own checkbox instead of the browser's.
- **The AI stops re-deciding what you asked for on every turn.** Its own notes on a run
  recorded what it had just done ("Reading the timeline → Reading the timeline") instead of
  what it had found, and the run brief repeated your request back to it under four different
  headings. So each turn started over: one real montage request spent thirteen minutes and
  six and a half minutes of that inside a single thinking step, re-deriving the same plan.
  Its notes now carry the actual finding ("5 tracks, 87 clips…"), and the brief states your
  request once.
- **The AI can no longer be told to check its notes with no way to open them.** When a run
  has gathered enough and is pushed to start editing, fresh searches are withheld on
  purpose — but so was the one tool that reopens what it already read. It went ahead and
  guessed clip lengths from filenames. That tool now stays available.
- **The "going in circles" detector actually runs.** It was checking the wrong thing and had
  been silently passing every run, which is why a run that kept re-reading the same footage
  was never stopped and redirected.
- **`trim_clip` says what it cannot do.** Moving a clip's edges also moves what it reads
  from the footage; the description now says so, and names the way to change one without the
  other. (ADR 0127)

- **A hallucinated analysis request can no longer reach the media engine.** On the retired
  planning path, the arguments the model wrote for an analysis step were passed to the engine
  without being checked against that tool's schema. Every AI tool call is now validated at the
  boundary before anything is dispatched, as the agent has always done.

### Added

- **Vercel AI Gateway as a selectable AI provider.** Settings → AI now lists **Vercel AI
  Gateway** alongside the existing providers: paste a gateway key, pick a `provider/model`
  slug (default `anthropic/claude-sonnet-4.6`), and edits run through it like any other
  provider. The gateway fronts 100+ upstream models behind one OpenAI-compatible endpoint,
  so a single key covers Claude, GPT, Gemini and the rest, with Vercel's spend tracking and
  failover in front of them. It reads the static `AI_GATEWAY_API_KEY` (Vercel's own variable
  name); the OIDC token flow is deliberately not used, since those tokens expire in about a
  day and a desktop editor cannot assume the Vercel CLI is present to refresh them.
  (`packages/ai-sdk`, `apps/desktop`, `apps/web-editor`)

- **A manual, real-provider capture path for the FramePilot 9.5 Foundation benchmark.**
  `pnpm eval:agent:foundation` proves the Foundation *contract* entirely offline, but two of
  the roadmap's Phase-0 exit rows — real-provider latency/cache evidence and a real-provider
  Tier B-D distribution — need a real model call a hermetic CI run cannot honestly fabricate.
  `pnpm eval:agent:foundation:real` now drives every Tier B/C/D agent-outcome scenario through
  the real `Orchestrator.streamAgent` path against a real Google Gemini call (via the existing
  `BaselineCaptureProvider` rig), reusing the same fail-closed grader as the offline suite. It
  runs only as a manual `.github/workflows/foundation-real-eval.yml` (`workflow_dispatch`) job
  gated on a `GOOGLE_API_KEY` repository secret — not on every push/PR, since these are real,
  billed calls. This closes the *measuring infrastructure* for those two exit rows, not the
  rows themselves: the semantic Tier B-D predicates (e.g. "long awkward pauses are shortened")
  have no automated grader yet, so most/all captured runs correctly report `status: 'failed'`
  even when the real provider call succeeded — see
  `docs/quality/FRAMEPILOT-95-FOUNDATION-BASELINE.md` for why that is honest, not a defect.
  (`packages/ai-sdk`, `.github/workflows`)

### Changed

- **Relicensed from fully proprietary to source-available, non-commercial.** The prior
  license barred running, modifying, or contributing to the source at all without prior
  written permission. The new license (v2.0) grants free rights to view, run, modify, and
  contribute to the source for non-commercial purposes; commercial use of any kind — resale,
  hosting as a service, internal business use, or incorporation into another commercial
  product — still requires a separate written license. The packaged, paid desktop app is
  unaffected — it remains a separate commercial product under its own terms.
  (`LICENSE`, `README.md`, `CONTRIBUTING.md`)

### Removed

- **Recipes are gone.** Saving a run "as a recipe", the saved-workflow shelf in
  Settings → Memory, and the fixed templates behind them (remove silence, add captions,
  improve pacing, add hook, punch in, export reels, filler cleanup) have all been removed.
  A template could only ever do the request it was written for, and deciding when it
  "matched" was the problem: ask for an intro *with keyframes* and the template took the
  job, did none of the keyframe work, and reported "no changes — instant, no AI needed" as
  if that were a success. Every command now goes to the assistant, which reads what you
  actually asked for. (`packages/ai-sdk`, `apps/web-editor`, `apps/desktop`)

### Fixed

- **The timeline's track controls no longer run off the edge of their column.** The lock
  and solo buttons were drawn past the end of the track-header column, underneath the
  clips, so the row ended in a clipped, broken-looking edge. The controls had been enlarged
  to a proper touch target without widening the column to match; the column now fits them.
  (`apps/web-editor`)
- **The Export dialog's header is a header again.** Its title sat jammed in the top-left
  corner with the close button stacked underneath it, because the header's styling was
  written for the Settings dialog only and never applied here. (`apps/web-editor`)
- **The assistant knows the shape of your footage before it starts.** The chapter-by-chapter
  map of what is in your clips existed but was never given to it. It now arrives with each
  run — read only from what has already been analysed, so starting a run on new footage is
  never slowed down or billed for it. (`apps/desktop`, `engine/python`)

- **The assistant can now actually see the frames it renders when you ask it a question.**
  Asking "how many people are on screen at 13.3s?" made FramePilot render that frame — and
  then never show it to the assistant. Answering a question uses a different path from
  making an edit, and only the editing path was attaching the picture; the question path
  passed along the note saying "the frame is attached as an image" with no image behind it.
  So the assistant either told you it had no visual access to a frame it had just rendered,
  or described one it had never seen, and the render (up to 40 seconds of work) was wasted.
  Frames now reach the model on both paths, are shown once rather than re-sent and re-billed
  every turn afterwards, and a frame served from the run's cache no longer claims to be
  attached when it isn't. (`packages/ai-sdk`; ADR 0096)
- **Asking FramePilot to look at something no longer counts as a failed edit.** "Look into
  the frame", "check 12s", "identify the people in this shot" were being classified as
  editing commands. They ran the full editing agent, which — correctly — cannot finish a run
  that changed nothing, so a question that was answered perfectly well ended under a red
  "this run ended without applying anything" banner. Inspecting is now understood as a
  question, however you phrase it. (`packages/ai-sdk`)
- **The assistant now knows what it can see before it answers.** It was never told whether
  your footage had been indexed for visual search, so it guessed at its own abilities — and
  answered questions about what is on screen by reading the timeline summary, which cannot
  see anything. Each run now starts knowing its visual coverage, and when something is
  unavailable it says what it can still do instead of naming an internal step you have no
  way to run. (`apps/desktop`, `packages/ai-sdk`)
- **Checking an edit is now about seven times faster and uses a quarter of the memory.**
  When FramePilot looked at an edit to see whether it worked, it decoded and measured your
  footage at full 4K — to compute averages and ratios that a much smaller frame produces
  identically. It now checks at a bounded size, and never decodes a clip larger than the
  frame it is being fitted into. On an eight-clip 4K sequence a checked frame went from
  273ms and 781 MB to 38ms and 176 MB. The same applies to the stills the assistant looks
  at while it works: asking for a small picture no longer renders a huge one first. Your
  exports are untouched and still render from the original camera files. (`engine/python`;
  ADR 0124)
- **Long AI runs no longer grow until they exhaust your machine.** On a multi-step run over
  4K footage, memory could climb into the tens of gigabytes and take the whole computer down
  with it. Making edits apply instantly had, as a side effect, let every step start its own
  full perceptual review at the same moment — and each of those was rendering real frames at
  your project's resolution and keeping all of them. Reviews now run one at a time, are
  skipped entirely when a later step has already rewritten the part of the timeline they
  were about (their verdict was being discarded anyway), and keep only the frames they
  genuinely need to compare. A run of any length now stays flat in memory instead of growing
  with the number of edits. (`packages/ai-sdk`, `engine/python`; ADR 0123)
- **The editor no longer does invisible work on every edit.** The history panel rebuilt every
  past version of your project each time anything changed — even when the panel was closed
  and had never been opened. It now reconstructs only the version you hover over. Alongside
  this, the assistant's activity feed stopped re-analysing every step's changes many times a
  second while a run streams. (`apps/web-editor`)
- **Preview stopped leaking video frames and audio.** Several paths — a decode interrupted by
  an edit, a seek overtaken by a newer one, and tearing down the player — dropped decoded
  frames without releasing them, and switching preview modes left every decoded audio track
  in memory. These accumulated for as long as the app stayed open.
  (`apps/web-editor`)
- **A failed render setup no longer strands ffmpeg processes.** If preparing a timeline
  failed partway — a missing file, an unreadable LUT — the media readers already opened were
  abandoned, each holding a live ffmpeg process and its decode buffers. They are now released
  before the error is reported. (`engine/python`)

### Changed

- **AI edits now apply to your timeline the moment they are made.** Previously an edit was
  held back until a full perceptual review had rendered real frames and audio through the
  engine — 30 seconds to four minutes on a real sequence — so the timeline sat still for the
  whole run and then everything landed at once. Even "Auto" apply mode worked this way.
  Edits are now committed as soon as they validate (still validated, still checked against
  the current timeline), and review runs afterwards, alongside the next step, reporting what
  it finds instead of holding the work hostage. If review spots a real problem the assistant
  fixes it in a following step; if it cannot, you get a clear note about what is wrong and
  where. (`packages/ai-sdk`, `apps/desktop`, `apps/web-editor`; ADR 0122)
- **Accept/Reject is gone — edits apply, and Undo takes them back.** The review cards, "Apply
  all", the keep-only-some-changes preview and the Manual/Auto dropdown have been removed.
  Reviewing a list of timeline changes never told you whether an edit was any *good*; only
  watching it does. Each step now shows what it changed with a jump straight to that point on
  the timeline, and a run footer offers **Undo run** to reverse the whole thing in one action
  for as long as it is still the most recent change. The before/after preview remains, as a
  read-only look at what happened. (`apps/web-editor`; ADR 0122)
- **The assistant now tells you when your own saved workflow is what ran.** Teaching a
  workflow rerouted the whole run to your saved settings but said nothing about it, so the
  feature paid off invisibly and looked as though nothing had been learned. Matching runs
  now say which workflow answered. (`apps/web-editor`)
- **Cuts snapped to the beat are reported instead of only logged.** When the planner moves
  proposed cuts onto real audio onsets it now says how many it moved — a craft decision the
  editor should see, not an internal detail. (`packages/ai-sdk`)

### Added

- **Tracking Lite is now a real, separately packaged tracking worker.** Point, region, and planar
  tracking are implemented as an on-demand Capability Pack artifact
  (`workers/tracking-lite/`) rather than as weight added to the base installer: point tracking uses
  pyramidal Lucas–Kanade flow, region tracking uses CSRT with confidence measured from appearance
  similarity instead of a boolean status, and planar tracking fits a homography anchored to the
  requested quad. When the subject is occluded the last known box is held and flagged, never
  extrapolated, and a genuinely lost target fails as `target_lost` instead of returning a
  plausible-looking fabricated track. The worker disables its own networking, cannot write to a
  project, runs one thread with a fixed seed for identical results across runs, and answers
  cancellation mid-track. Desktop invocation, platform builds, and signed publication follow.
  (`workers/tracking-lite`)
- **Tracking Lite now proves itself against real video, and ships a real supply-chain record.** The
  pack pins exact dependency versions with wheel digests, and its licence notice and SBOM are
  generated from the environment that actually resolves rather than written by hand — including the
  LGPL components the OpenCV wheel redistributes, which the catalog must disclose before you approve
  a download. A separate build job encodes and decodes real video of a moving subject and requires
  every tracker to recover the true motion within 8 pixels, to disagree with a mirrored trajectory,
  to produce identical results run to run, and to report a subject that leaves frame as lost instead
  of inventing where it went. (`workers/tracking-lite`, `.github/workflows`)
- **The desktop app can now run the tracking pack under its own authority.** FramePilot picks the
  exact installed tracking release, holds it in place for as long as the job runs so it cannot be
  removed mid-track, and refuses to start against a project that has changed since the request was
  made. A pack that is missing produces an install offer, a pack that is damaged says so instead of
  looking absent, and a tracker that genuinely loses its subject reports that rather than a made-up
  result. (`apps/desktop`)
- **A measured track becomes a normal, undoable edit.** Tracker output now passes through one
  deterministic policy before it touches your timeline: uncertain or occluded frames never steer the
  mask, brief losses are bridged, a long loss is refused instead of guessed, jitter is smoothed, and
  no single bad frame can throw the mask across the picture. The result applies as one patch that
  undoes exactly, survives save and reload, and records which pack version measured it.
  (`packages/editor-core`)
- **Ask FramePilot to track a subject and it plans the job from what you drew.** Draw a mask around
  the subject and the editor works out the rest — which clip, which frames, whether to follow a
  point, the whole box, or the surface as a plane — and refuses clearly when there is nothing to
  track rather than guessing at a region. An overlay can then follow the result: it stays exactly
  where you placed it and moves with the subject, and while the subject is hidden it stops following
  instead of drifting on a stale guess. (`packages/ai-sdk`, `packages/editor-core`,
  `apps/desktop`)

- **Updates and add-on downloads now have a verified path to your machine.** Before an update is
  published, FramePilot checks that the update manifest actually matches the files being shipped —
  right file, right size, right fingerprint, right version — because an update manifest that points
  at the wrong thing breaks updating for everyone already installed and cannot be repaired by
  shipping a fix afterwards. The same build refuses to ship if an optional add-on's payload has
  crept into the main installer, which is what keeps the download small. Setting up the signing key
  that add-ons are verified against is now a single documented command, and the key is written in a
  way that keeps it out of build logs. (`scripts`, `packages/capability-packs`)

- **FramePilot can now find the people in your footage, without shipping a model in the app.**
  A new Subject Intelligence pack detects faces, people and objects and cuts a matte around a
  subject you point at — downloaded on demand, run entirely on your machine, with networking
  disabled inside the worker so nothing about your footage leaves the computer. It is honest about
  what it cannot see: no people found means no people found rather than a box in the middle of the
  frame, pointing at empty background says there is nothing there instead of inventing a matte, and
  the exact models that produced a result are recorded with the edit. The weights are pinned and
  checked against their published fingerprints every time they load, so a swapped model stops the
  pack rather than quietly changing your results. (`workers/subject-intelligence`)

- **Framing checks can now be confirmed on your own machine.** When FramePilot moves or crops a
  shot, it checks that the subject is still framed. That check can now be answered locally by the
  Subject Intelligence pack instead of a cloud model — no footage leaves the computer and there is
  nothing to pay per check. It stays strictly inside what it can actually judge: it will tell you a
  face is cut off at an edge, it will not pretend to judge whether a transition reads, and finding
  nobody in the shot leaves the check unconfirmed rather than failing a perfectly good edit on
  B-roll. (`packages/ai-sdk`)

- **Grades and audio edits are now proven from the exported file, property by property.** A grade
  has to change the picture in the direction it claims and leave every other layer's pixels
  untouched, so a colour change that leaks across shots can no longer pass as a working grade. A
  gain cut has to make the exported audio measurably quieter rather than merely different, and
  normalization has to lift a quiet source — with a control proving the lift came from normalization
  and not from re-exporting. Each proof is paired with a plausible wrong answer that must fail it.
  (`engine/python`)

### Changed

- **Looking at your edit is now nearly instant after the first look.** Rendering a frame of
  your timeline meant rebuilding the whole sequence from scratch every single time — about
  0.8 seconds per clip before the picture was even started, so on a 37-clip sequence every
  frame cost over half a minute and five frames cost three minutes. The built sequence is now
  kept and reused while nothing has changed: the first frame still costs what it costs, and
  the ones after it came back in about a second in testing. Change anything and it rebuilds,
  so you are never shown a stale picture. This also lifts a hard ceiling — past roughly 150
  clips these requests simply ran out of time and were abandoned, and the edit was built
  without the picture the AI asked to see. (`engine/python`)

- **The sidebar shows what the AI is actually doing.** A request spent its first half-minute
  understanding what you asked and drafting a plan, with nothing on screen for any of it —
  the app looked frozen at exactly the moment it was thinking hardest. Those phases now
  appear in an **Activity** list with live timers, alongside the plan itself rather than
  instead of it. (`packages/ai-sdk`, `apps/web-editor`)

### Fixed

- **Committing an ordinary edit no longer reports failure after it already saved.** The
  renderer transport facade replaces a successful same-revision commit's project with a
  compact patch envelope (to shrink the IPC payload); the desktop main process was
  re-parsing that envelope as a full project to reconcile Capability Packs, which always
  threw after the write, recovery snapshot, and WAL entry had already completed —
  reporting `invalid_patch` for every ordinary patch on the primary edit path used by both
  users and the AI. (`apps/desktop`)
- **A Capability Pack worker that exits before reading its input can no longer crash the
  app.** Writing to a dead worker's stdin raised an unhandled `EPIPE` with no listener on
  the stream; it is now caught and reported as a normal worker failure. (`packages/capability-packs`)
- **Restarting the render sidecar (after a pack install or storage relocation) no longer
  leaves rendering, exporting, and transcription dead until the app restarts.** `stop()`
  killed the old process without detaching its exit listener, so the dying process's
  delayed exit event could mark the newly started sidecar as failed. Listeners now check
  they still belong to the current process before touching state. (`apps/desktop`)
- **Installing a signed Capability Pack on Windows no longer gets quarantined regardless
  of a valid signature.** The Authenticode check spawned bare `powershell.exe` with a
  wholesale-replaced environment that dropped `PATH`, so the spawn itself failed
  (`ENOENT`) and was misreported as an untrusted executable. Process-launch essentials
  (`PATH`, `SystemRoot`, etc.) are now preserved. (`packages/capability-packs`)
- **The release workflow now actually signs macOS builds and publishes the update feed.**
  Both steps gated their `if:` on a variable defined only in that same step's own `env:`
  block, which GitHub Actions does not expose to that step's `if:` — so both conditions
  were always false and the steps silently no-opped. The variables now live at job level.
  (`.github/workflows/release.yml`)

- **Adding captions can no longer delete an unrelated overlay.** When a project had no
  dedicated caption track and captions landed on an `overlay` track instead (the same
  fallback logos, watermarks, and other graphics use), asking for captions could wipe
  that overlay content along with any previous caption set. Clearing now only ever
  touches clips it actually generated. (`packages/ai-sdk`)

- **Stopping a run during its final review check now reports "cancelled", not "failed".**
  Clicking Stop in the narrow window while the quality check was finishing its verdict
  showed the run as failed and surfaced its unreviewed edits as if they were a real
  answer, instead of respecting the cancellation like every other stop point in the run.
  (`packages/ai-sdk`)

- **Frame and evidence requests against the same edit no longer race each other.** Under
  real concurrent load, two requests hitting a freshly built composition at once could
  return a frame from decoders that had just been closed by an unrelated cache eviction,
  or each pay the full multi-second compile cost separately instead of one waiting on
  the other's result. (`engine/python`)

- **Visual indexing no longer double-processes an asset or loses progress under
  concurrent requests.** Two indexing calls landing at once for the same project could
  both read the same starting point, both re-embed the same asset, and have the second
  write silently overwrite the first's progress. (`engine/python`)

- **A rejected edit is kept when the check actually looked at it.** When semantic review
  examined an edit and judged it wrong, the work was discarded; now it is handed to you with
  the finding, like every other check. A review that could not run at all — for example
  because it needs your permission to send media — still stops without releasing anything,
  because that is a permission answer, not an opinion about the edit. (`packages/ai-sdk`)

- **Models that don't accept a temperature setting now work.** Newer reasoning models reject
  the creativity setting outright, so every request to one failed and the app was unusable
  with them. FramePilot now notices when a model says it doesn't take that setting, drops it
  for that connection, and carries on — without ignoring it for the models that do honour it.
  (`packages/ai-sdk`)

- **An interrupted run can be recovered again.** A run stopped mid-flight could leave behind a
  record FramePilot then refused to read, so it could never be tidied up: it failed to recover
  on every single launch, forever. Those records load again and the runs close properly.
  (`packages/ai-sdk`)

- **A repair that changes nothing no longer reports itself as broken.** When the automatic
  repair decided there was nothing to change, FramePilot called it "did not produce a valid
  patch" — sending you looking for a broken edit that never existed. It now says what actually
  happened: the repair made no changes, and the issue review found is still there.
  (`packages/ai-sdk`)

- **A run that fails its quality check no longer throws away the work it did.** When the
  perceptual check found a problem it could not automatically repair, FramePilot discarded
  every edit of the run — you were left with a warning and a Retry button after it had
  planned, analysed your footage, and made and validated real edits. The edits are now handed
  to you, clearly marked as not confirmed by review and carrying the specific finding, so you
  can look at them and decide. They can never be applied automatically in that state.
  (`packages/ai-sdk`)

- **The sidebar now shows the check running instead of going quiet.** Checking an edit against
  the rendered picture and sound is the longest part of an editing run — up to a minute on a
  real sequence — and the sidebar said "Done." and then showed nothing at all until it
  finished. The check now appears in the step list like every other step, with a live timer,
  so the wait is visible and named. (`packages/ai-sdk`, `apps/web-editor`)

- **Asking for captions on a project that already has them now works.** Captions are named
  after the moment they appear, which is what lets a regenerated set be recognized as the
  same captions rather than a second copy — but it also meant that asking a second time
  (a different template, a re-run transcript, a changed cut) collided with the captions
  already on the track and the whole request failed on the first cue. Since a template
  change re-groups the words, the second set is not the same set anyway. FramePilot now
  replaces the caption set on that track: your new captions land with the template you
  asked for, and one undo brings the previous set back. (`packages/ai-sdk`)

- **Perceptual review now finishes instead of timing out on real projects.** FramePilot
  checks its own edits by measuring the actual picture and sound at every cut it made, and
  it gave up on that check after two minutes — less time than the check needs on a sequence
  of any real size, so on a large edit it always gave up, and every result came back
  "applied but not reviewed". The engine and the app now work to one shared time budget:
  the largest batch of measurements the engine will accept is one the app will actually
  wait for. Measurements are also taken in playback order, which on longer sequences is
  roughly twice as fast as jumping around the timeline for them.
  (`engine/python`, `packages/ai-sdk`)

- **One slow analysis no longer breaks every other analysis in the run.** Reading your
  footage with an understanding model takes minutes on a large project, and while it ran the
  engine could not answer anything else at all — so beat detection and visual search, sitting
  in the queue behind it, were reported as failures they never got the chance to attempt. The
  edit was then built with none of them. Analyses now run alongside each other, and the ones
  that legitimately take minutes are given minutes. (`engine/python`, `packages/ai-sdk`)

- **An edit built without the analysis it needed now says so.** When a requested analysis
  came back empty, FramePilot carried on without telling the editing step anything was
  missing — and asked for a beat-synced montage with no beat grid, it produced evenly spaced
  cuts through your clips in the order they sit in the bin and presented that as synced to
  the music. The editing step is now told exactly which analysis is missing and instructed
  not to invent a substitute, so you get the part it could genuinely do, plus a plain
  statement of what it could not. (`packages/ai-sdk`)

- **Big edits no longer fail on their own size.** Asking for a montage of thirty-plus cuts could
  end in `Too big: expected string to have <=256 characters` and a Retry button. FramePilot labels
  each step of a run so it can recognise repeated work, and it was building those labels out of the
  full text of everything the step did — so the more the step edited, the longer its label, until it
  broke the run's own record and took the run with it. Labels are now a fixed size no matter how
  much work a step does. (`packages/ai-sdk`, `apps/desktop`)

- **A music bed no longer fails review for starting.** Laying music across a montage made FramePilot
  check for an audio "discontinuity" at the very first frame of the programme — where there is no
  cut, only the music beginning — and the level it measured there threw away the whole edit after it
  had already been applied and validated. Continuity is now checked across actual cuts, and only
  where the programme has sound on both sides of one; every other window is still metered for level,
  so a genuinely clipped or jarring mix is still caught. (`packages/ai-sdk`, `engine/python`)

- **Mixing audio no longer takes several rejected attempts to get right.** The audio tool advertised
  every setting as valid for every job, so asking it to ride a level could come back with a wall of
  refusals about EQ bands and fades that were never going to be accepted — sometimes losing the edit
  entirely when a repair attempt made the same call again. Each job now offers only its own settings,
  and a setting filed under the wrong one says which job owns it. (`packages/ai-sdk`)

- **Stopping a run can no longer leave a visual check counted as confirmed.** If you cancelled while
  FramePilot was still looking at the render, a review already in flight would finish and its answer
  would still count toward letting the edit commit. Cancelling now leaves every visual objective
  unconfirmed — including one whose answer arrives after you stopped — so a stopped run cannot end in
  a committed edit on the strength of a check you interrupted. (`packages/ai-sdk`)

- **Real Capability Pack workers can satisfy the signed health handshake.** The installer now passes
  the approved release identity and capability roster into health-check mode, avoiding a circular
  requirement to embed a release digest that cannot exist until after the artifact is hashed.
  (`packages/capability-packs`)
- **Sampling settings reach every OpenAI-compatible chat provider again.** OpenRouter,
  NVIDIA, and custom OpenAI-compatible servers now receive an explicitly requested
  temperature; requests that omit it continue to leave the provider default untouched.
  (`packages/ai-sdk`)
- **Professional editor activity cards use editor language instead of raw tool ids.** Color
  measurement, timeline, motion, color, tracking/mask, and audio commands now have explicit
  sidebar labels and domain-appropriate icons. (`apps/web-editor`)
- **Caption review stays operable in the narrow editor rail.** Virtualized cue rows now reserve a
  stable, non-overlapping action area, so editing and merge controls cannot intercept each other;
  undoing the first track style also resets the gallery to the restored template. The previously
  disabled caption and visual E2E contracts now follow the current Review → Style → Generate,
  Inspector-category, and AI-mode workflows. (`apps/web-editor`, `tests/e2e`)
- **CI now proves the release instead of reporting placeholders.** Pull requests and `main` pushes
  automatically run blocking functional and visual E2E, a mandatory desktop build, a real
  render-plus-validation fixture, and all 33 cross-runtime professional-operation render evals.
  The local `pnpm verify` command now mirrors those release gates; `verify:core` remains the fast
  development loop. (`.github/workflows/ci.yml`, root tooling)
- **The desktop release workflow is valid when signing secrets are absent.** The optional macOS
  certificate is projected through step environment before its condition is evaluated, avoiding a
  GitHub workflow-parse failure on every push. (`.github/workflows/release.yml`)
- **The web editor is strict-type clean again.** Manual patch persistence now keeps a stable bridge
  capability across asynchronous commits, imported media chunks cross IPC as owned
  `ArrayBuffer`s, and migrated legacy speech providers are ignored before a background job is
  created. (`apps/web-editor`)
- **Unreviewed AI edits can no longer slip through auto-commit when the reviewer is offline.** A
  temporal-review outage now marks the released proposal as unverified, and the desktop keeps it in
  human review even under auto-commit policy. Successfully reviewed edits carry an explicit verified
  disposition, and a missing legacy disposition is review-only too. (`packages/ai-sdk`, `apps/desktop`)
- **Accepted AI edits are idempotent across browser reloads and desktop transport retries.** Browser
  proposals and decisions now enter the shared durable WAL, repeated decisions produce one event,
  and recovery never re-emits a diff. Desktop recognizes an identical patch already present in
  persisted history and returns the existing full project/revision without another write, revision
  bump, or renderer-side patch application; patch-id collisions fail closed. (`apps/web-editor`,
  `apps/desktop`, `packages/shared-types`)
- **A stale Source Monitor selection no longer poisons the next AI request.** Closing the monitor or
  removing its asset clears the ephemeral snapshot; a vanished source asset is omitted from context
  while malformed live marks and clocks still fail closed. (`apps/web-editor`, `packages/ai-sdk`)
- **Professional controllers now reject project-only revision drift.** The live host revision is
  checked independently from the captured interaction/timeline snapshot, and multi-command domain
  tools validate and reverse their combined patch before releasing operations. (`packages/ai-sdk`)
- **Rendered professional evals inspect the applied project, not the fixture from before the edit.**
  The runner now sends the persisted post-edit revision to acquisition, and audio-only timelines
  receive a deterministic black picture canvas so their real mix remains renderable and measurable.
  (`packages/ai-sdk`, `engine/python`)
- **Lowering a clip's volume no longer wipes its EQ, compressor, or level ride.** Setting a plain
  gain on a clip you had just cleaned up used to silently delete that work — the edit reported
  success and you only found out on playback. Saying nothing about a processor now leaves it alone;
  clearing one is something you ask for. (`packages/editor-core`, `engine/python`, ADR 0113)

### Added

- **Semantic edit review now runs inside the shared production gate.** Motion, crop, mask,
  tracking, and transition operations declare bounded visual questions; FramePilot renders up to
  four frames from the unsaved edited project and requires a strict one-shot verdict before marking
  the proposal verified. Reviewer provider/model/prompt and exact local pack identity are recorded,
  and cloud media egress is blocked before rendering unless the run carries explicit consent.
  (`packages/ai-sdk`, `apps/desktop`)
- **On-demand tracking workers now have a real protocol contract.** Point, region, planar,
  face/object detection, and segmentation jobs use revision-bound sandboxed media handles,
  normalized geometry, bounded progress/results, confidence and occlusion, exact backend/model
  lineage, and typed terminal failures. The runtime resolves symlinks before launch, strips the
  process environment, starts without a shell, matches result identity exactly, and enforces
  cancellation/timeouts. Heavy native/model dependencies remain outside the base application.
  (`packages/capability-packs`)
- **Projects can pin heavyweight professional capabilities without bundling their models.** Schema
  v19 adds platform-neutral, immutable Capability Pack release pins with a migration that never
  guesses dependencies from existing tracks or effects. A host-neutral pack package now validates
  HTTPS-only platform artifacts, canonical release digests, Ed25519 catalog signatures, worker
  handshakes, install approvals/progress, storage records, pins, leases, and monotonic install
  lifecycles. Its host storage authority now uses atomic index commits, crash lease recovery,
  corrupt-index quarantine, project pin/lease guards, and two-phase removal. Explicitly approved
  artifacts can now download outside the app bundle with conservative ETag/Range resume, shared
  in-flight work, cancellation, disk-space refusal, exact-length checks, and SHA-256 verification.
  Raw and ZIP artifacts extract into disposable staging with an exact signed allowlist and reject
  traversal, symlinks, duplicates, extras, omissions, overwrites, and expansion-limit violations.
  Executables must match the catalog's exact Apple Team ID or Windows certificate SHA-256 and pass
  native OS trust checks, then return a bounded worker handshake matching their signed identity,
  protocol, and capability set before installation can continue.
  The host-neutral installer now commits a recovery receipt, immutable directory, and atomic index
  in order; coordinates separate processes; quarantines trust/health failures; cleans cancelled or
  abandoned staging; and re-verifies a committed receipt before repairing an interrupted index
  commit. A broken progress observer cannot roll back or misreport an otherwise valid transaction.
  Catalog trust now starts from offline root public keys and supports time-bounded, non-transitive
  online signing keys with root-controlled rotation/revocation, future-date checks, durable rollback
  prevention, and corrupt-state quarantine. Catalog expiry never disables an already installed pack.
  Storage accounting now reports state totals and per-project usage, shows project/lease blockers,
  and can propose quarantined-first then LRU cleanup. Nothing is evicted during planning; execution
  requires the user's exact displayed identity set and rechecks live pins and leases before removal.
  Desktop IPC now keeps catalog URLs, manifests, trust keys, paths, and install commands in main;
  renderer approvals can reference only a short-lived main-verified proposal. Settings → Storage
  shows real usage, health, pins, leases, progress, and explicit cleanup review, while browser builds
  never attempt native downloads. Users can move the pack store to an empty custom folder through
  the native picker: FramePilot blocks active installs/workers, copies into staging, validates the
  index, commits the durable pointer atomically, and retains the old copy for recovery.
  Automatic capability-invocation prompts are still intentionally not advertised as complete.
  Project open/save/patch now reconciles exact immutable pack pins into storage, including unhealthy
  matching versions, so cleanup cannot remove a closed-project dependency by accident. Missing
  dependencies open an explicit review gate: the app rereads the active project in main, proposes
  only its signed pinned release, displays size/license/privacy/platform facts, and downloads only
  after a second exact approval. The success event waits for the durable project pin; degraded mode
  is explicit, and render-required missing packs still refuse export. Locate/cloud alternatives
  remain unavailable until a verified provider exists.
  Packaged local transcription now uses the same signed on-demand platform instead of Python's
  direct 574 MB model download. The base app no longer discovers a bundled Whisper helper; Settings
  reviews and approves the exact `framepilot.local-whisper` release, and Electron injects only the
  healthy immutable pack's CLI/model paths into the sidecar. Install and storage relocation restart
  the sidecar with refreshed verified paths. Source-development setup remains available separately;
  production macOS/Windows artifact publication is still a release gate.
  Release operators now have one offline `framepilot-pack` command to inventory staged payloads,
  reject symlinks and unapproved licenses, derive exact archive/file hashes and a deterministic
  SBOM, refuse false logical release digests, sign Ed25519 catalogs, emit digest-addressed CDN
  publication plans, and create strictly newer signed rollback catalogs without replacing old
  bytes. Private keys are read from files and never enter command arguments or generated output;
  actual platform worker builds, signing/notarization, and CDN publication remain open gates.
  Automatic subject tracking resolves to the on-demand Subject Intelligence pack rather than
  implying a bundled CV engine. Capability-triggered approval and project dependency choices remain
  under active implementation and are not silently invoked. (`packages/timeline-schema`,
  `packages/capability-packs`, `packages/ai-sdk`, `engine/python`, ADR 0114)
- **Every browser and desktop editing route now enters the same review boundary.** Browser edits,
  recipes, planned edits, agents, and routed commands publish the canonical lifecycle and fail closed
  to an unverified proposal when no temporal reviewer is configured. Desktop recipes and planned
  edits now run in the hardened main process with validated IPC and durable lifecycle records instead
  of executing in the renderer or being unavailable. (`apps/web-editor`, `apps/desktop`,
  `packages/shared-types`, `packages/ai-sdk`)
- **Durable AI-run policy is now host-neutral.** Sequence and project consistency, event
  idempotency, migration, WAL bounds, snapshot checkpoints, quarantine, retention, and cache limits
  live in AI SDK's shared `RunStore`; Electron retains only its fsync/atomic-rename filesystem
  adapter. Browser IndexedDB can now use the exact same lifecycle authority instead of growing a
  second implementation. A browser adapter now provides transactional IndexedDB WAL/snapshot and
  quarantine records; environments without IndexedDB use a namespaced localStorage fallback capped
  at one million characters per run and four million total, failing closed at the limit. Browser
  edit, recipe, planned-edit, agent, and auto editing routes now record their canonical lifecycle and
  terminal snapshot without persisting a command that could reapply a patch after reload. The
  sidebar now finds an interrupted browser run, durably classifies it as a process-restart failure,
  and projects only its error/status; it never re-enters the orchestrator or patch bridge. Normally
  observed terminal runs clear their handles so they are not immediately recovered twice.
  Browser edit, recipe, planned-edit, agent, and auto editing routes are now covered by one terminal
  durability matrix. Proposal-producing routes persist pending/committed decisions, and a
  deterministic planned-edit fixture proves a real accepted proposal with the same terminal outcome
  as desktop rather than counting a no-change mock as coverage.
  (`packages/ai-sdk`, `apps/desktop`, `apps/web-editor`)
- **MCP's professional-editor boundary is explicit.** Portable explicit-target operations remain
  schema-validated and reversible over MCP; controllers that require the live editor selection,
  playhead, Source Monitor, effects, or keyframes are omitted from discovery and reject direct calls
  with typed `host_ui_only`. (`packages/mcp-server`)
- **FramePilot can now look at its own work — but only where looking is the only way to know.**
  Some things a measurement settles: whether a cut landed on the right frame, whether the sound is
  peak-safe. Some it cannot: whether you are still in frame after a reframe. For those, FramePilot
  now looks at the finished frames and tells you what it sees. It is deliberately narrow — it can
  fail an edit that measured clean, and it can never bless one that measured broken. If it cannot
  tell, it says "unverified" and treats that as a problem rather than as approval, because the one
  question the numbers could not answer is the last one that should get waved through.
  (`packages/ai-sdk`)
- **Grade a whole camera at once, and keep faces out of it.** "Match all of camera B to this shot"
  now grades every clip cut from that camera file in one go — the grouping follows the footage, so
  it stays right no matter how the shots come to look. And when you ask FramePilot to protect skin
  while matching, it measures how much of the shot is actually skin-toned and holds the white
  balance back until faces stay within 8% of the warmth they started at. If there is too little skin
  in the shot to read, it tells you that instead of quietly claiming it protected something.
  (`packages/ai-sdk`, `engine/python`)
- **Clean up and shape a clip's sound: EQ, compression, and a level you can ride.** Ask FramePilot
  to roll off the rumble under a voice, take the harshness out at 3 kHz, even out a performance that
  swings between a whisper and a shout, or dip the music under a line and bring it back. EQ, the
  compressor, fades, and ducking all sit on the one clip you selected, and every one of them undoes
  exactly. A level ride is a curve on the clip, authored in frames, and it *replaces* the clip's
  level rather than stacking with it — so if a clip already has a ride, FramePilot says so instead of
  quietly accepting a level change you would never hear. The rumble filter is measured, not
  approximated: an 80 Hz high-pass is -3 dB at 80 Hz, at any project frame rate.
  (`packages/editor-core`, `packages/ai-sdk`, `engine/python`, ADR 0113)
- **Cut between cameras: "switch to the tight camera here".** Group the cameras that filmed the
  same moment, tell FramePilot how far apart they started rolling, and it cuts at your playhead to
  the same instant from the other lens — not the same timestamp, which is a different moment
  whenever the cameras did not start together. It cuts the shot at the playhead, changes only the
  picture, and leaves your sound exactly where it is, so a camera change never becomes an audible
  jump in room tone. Undo restores the shot exactly. If a camera has no sync offset yet, FramePilot
  says so and names the one it needs instead of guessing — a cut to the wrong moment looks perfectly
  fine in the timeline, which is what makes guessing worse than asking. Sync is something you tell
  it; nothing is inferred from file names or folders. (`packages/timeline-schema`,
  `packages/editor-core`, `packages/ai-sdk`, ADR 0112)
- **Audio tracks can now carry a role — dialogue, music, or sfx.** This is what makes "duck the
  music under the dialogue" mean something specific instead of something guessed. Roles are always
  set by you, never inferred from a track or file name: a lane called "music" often holds a
  voice-over, and quietly mixing the wrong thing is the kind of mistake you only notice on playback.
  Existing projects open unchanged with no roles assigned, and nothing is labelled behind your back.
  (`packages/timeline-schema`, `engine/python`)

- **"Duck the music under the dialogue" now works as said.** Once your tracks carry roles, the
  agent ducks every music clip under the dialogue track without you selecting anything. If no track
  carries the role you named, or two tracks both claim it, it asks you to label the track instead of
  picking one — the wrong bed ducking is silent in the timeline and only audible on playback.
  Selection-based ducking still works unchanged for projects with no roles yet. (`packages/ai-sdk`)

- **The agent can check your mix against a delivery loudness target.** It measures programme
  loudness the way platforms do (EBU R128), per role if your tracks are labelled, and flags a mix
  that is too quiet as well as one that is too loud — either way the mix you approved is not the
  mix the audience hears. (`engine/python`, `packages/ai-sdk`)

- **The agent can now measure one role on its own — just the music, or just the dialogue.** It
  renders that role with everything else muted, so "how loud is the dialogue" answers about the
  dialogue rather than the whole mix. If no track carries the role you asked about, it says so
  instead of reporting silence as if the answer were reassuring. (`engine/python`)

### Fixed

- **Long stretches of audio were being reported as silent.** Checking the loudness or peak of
  anything longer than about a second and a half came back as digital silence — a confident, wrong
  answer with no error to warn you. Any window is now measured correctly. (`engine/python`)

- **External agents can no longer invoke editing tools that need your editor open.** Tools that
  depend on what you have selected, where the playhead is, or what the source monitor is showing
  were hidden from the MCP tool list but could still be called by name. They are now refused
  outright with a clear reason, so an external agent cannot act on interaction state it does not
  have. (`packages/mcp-server`)

### Added

- **The same edit now behaves identically whether it comes from the app or an external agent.** A
  parity fixture pins that the in-app path and the MCP path produce the same operations, the same
  validation result, and the same change to your timeline for a given command — and that an illegal
  edit is refused by both without committing anything. (`packages/mcp-server`)

- **Every professional editing controller is now proved against a real render, not a stub.** Cuts,
  motion, grades, tracking, and mixes each have an objective fixture that renders synthesised media
  through the actual engine and measures the result: a cut lands on the intended frame with sound
  continuous across it, a move ramps smoothly without ever exposing the canvas, a brighter grade
  genuinely brightens the picture while staying broadcast legal, a tracked region never leaves the
  frame or jitters, and a quieter mix is measurably quieter and safe from clipping. If the engine
  ever stopped applying one of these for real, the fixture fails — a correct-looking project file is
  no longer accepted as proof. (`engine/python`)

- **Professional capability promises now have an eval scorecard instead of demo-only coverage.**
  All 33 currently advertised editable timeline, motion, color, manual tracking, and audio
  capabilities require an explicit fixture registration across resolve, compile, validate, apply,
  invert, verify, persistence, and host-parity stages; new capabilities fail drift checks until a
  row is added. Unsupported automatic tracking keeps its real CV-engine reason and is never counted
  green. Every one of those 29 rows now runs as an executable case: it resolves a real referent
  from a live editor snapshot, compiles through the real domain compiler, and proves patch
  legality, exact undo, save/reload, transport stability, and temporal-review planning — then
  asserts the editorial result, so a roll only moves the shared cut, a slip leaves timeline
  placement untouched, a grade lands on one canonical layer without touching unselected shots, and
  a tracked region stays inside the frame. Drift now fails in both directions: a registered
  capability with no runnable case, or a case with no registration. A row only earns its
  verification stage when rendered evidence is actually acquired and reviewed — planning a check is
  no longer treated as having made it. A one-shot Node-to-Python gate now stages isolated synthetic
  media and requires all 33 applied projects to compile, acquire, and pass the production temporal
  reviewer. Property-specific pixel/audio negative controls remain the next semantic-depth gate.
  (`packages/ai-sdk`, `engine/python`)

- **Selected audio now has a professional, resolver-gated mix path.** The agent can level, mute,
  peak-normalize, and add frame-accurate fades to “this,” “these,” or the clip under the playhead
  while preserving omitted settings from the canonical clip mix. It can also duck the primary
  selected bed track under exactly one other selected audio-capable track; ambiguous sidechains
  fail closed instead of guessing dialogue/music roles. TypeScript and Python now reject self-duck
  links and reductions without a sidechain, preserve equal-power/smooth fade curves consistently,
  and request beginning/middle/end mix evidence even for embedded audio on video clips.
  (`packages/editor-core`, `packages/ai-sdk`, `engine/python`)

- **“Track this mask” now has an honest professional command path.** The agent resolves one live
  shot, takes normalized geometry and manual correction keyframes from its existing rectangle or
  ellipse mask, compiles a reversible canonical tracker, and requests bounded inside-frame/jitter
  evidence from the unified temporal reviewer. Canonical masks and trackers replace by ID instead
  of stacking. Automatic face/object/planar/segmentation tracking remains explicitly unavailable
  until a real CV engine is approved; the agent cannot guess a region or claim an automatic track.
  (`packages/editor-core`, `packages/ai-sdk`, `engine/python`)

- **Reference-shot color matching now consumes measured evidence instead of guessed values.** The
  agent measures target and reference shots through the deterministic render path, stores opaque
  revision-bound handles, and derives restrained exposure, contrast, saturation, temperature, and
  tint corrections from complete tonal statistics. Match deltas accumulate onto the already
  measured primary grade instead of replacing it, and the strict conditional tool contract remains
  compatible with providers that reject top-level union schemas. Wrong-source, stale, wrong-clip,
  incomplete, or visually obstructed measurements are rejected before a patch is built.
  (`packages/ai-sdk`, `packages/editor-core`, `engine/python`)

- **Color evidence now measures tonal distribution, not only channel endpoints.** Render-backed
  scope samples add per-channel mean, 10th/50th/90th percentiles, and near-black/near-white pixel
  ratios while remaining compatible with recorded evidence v1 batches. These measurements provide
  the deterministic input needed for honest reference-shot matching and clipping review; matching
  still refuses legacy min/max-only evidence. (`engine/python`, `packages/ai-sdk`)

- **Selected shots now have a deterministic primary color-correction path.** The color controller
  resolves “this,” “these,” or the playhead from live editor state and compiles explicit bounded
  exposure, contrast, saturation, white-balance, shadow, and highlight values into reversible
  commands. Each clip gets one stable primary-correction node, so repeated adjustments merge
  without stacking while separate creative LUT/look layers remain untouched. The tool refuses to
  infer a grade or claim shot matching without measured visual evidence. (`packages/editor-core`,
  `packages/ai-sdk`)

- **The agent can now animate a selected property like an editor, not by inventing keyframe
  arrays.** A professional motion controller resolves the live clip, selected property, playhead,
  easing, and frame duration into a revision-bound `animate_clip_property` command. It can animate
  toward a value or continue the established trajectory, rejects ambiguous property selections and
  out-of-clip windows, and can sample every frame to prevent transforms from revealing the canvas.
  The motion compiler validates property limits and returns an exact undo before the domain tool
  emits any operation. (`packages/editor-core`, `packages/ai-sdk`)

- **Professional timeline intent now has a real controller instead of tool-local choreography.**
  `TimelineEditObjective` resolves live source/sequence state into typed `EditorCommand` batches,
  preserving evidence-linked picture/sound sync by default and requiring an explicit opt-out for
  asymmetric edits. Ambiguous companions fail closed, and camera-angle intent is represented but
  truthfully rejected until multicam angle groups are schema-backed. The existing compiler remains
  the only layer allowed to emit reversible timeline operations. (`packages/ai-sdk`)

- **The AI now receives the editor state behind words like “this” and “here”.** Each turn captures
  the live playhead, selected clips, primary clip, tracks, timeline range, and project/timeline
  revisions in a versioned interaction snapshot. Browser and desktop runs carry the same shape;
  Electron validates and bounds it before use. A new deterministic target resolver refuses stale,
  missing, or ambiguous clip/edit-point/track/range references instead of silently choosing one,
  and mutating callers can require the live host revision to match the captured turn. This is the
  first shipped slice of the professional-editor control plane. (`packages/ai-sdk`,
  `packages/shared-types`, `apps/web-editor`, `apps/desktop`)
- **The AI can now see the professional controls the editor is actually using.** Selected effect
  layers, exact keyframes, and the source monitor's loaded asset, playhead, and in/out marks join the
  same ephemeral turn snapshot as clip selection. Browser state is filtered against the live
  project; Electron bounds the wire shape and independently rejects references that are not in its
  authoritative project. None of this panel state is persisted or added to undo history.
  (`packages/ai-sdk`, `packages/shared-types`, `apps/web-editor`, `apps/desktop`)
- **The timeline engine can now perform a true non-destructive source slip.** A new reversible
  source-range operation changes which source frames play while keeping the clip fixed on the
  timeline, with matching TypeScript/Python behavior and speed-duration validation. It is the
  engine primitive for the forthcoming professional slip command. (`packages/editor-core`,
  `engine/python`)
- **Professional roll, slip, and slide edits now have deterministic command compilers.** They accept
  revision-bound integer-frame intent, validate source handles, locks, adjacency, minimum duration,
  and final patch invariants, then return both the edit patch and its exact undo. Rational source
  and sequence rates prevent 29.97/23.976 drift, and unsupported retimed-boundary cases fail
  explicitly instead of assuming 1x footage. (`packages/editor-core`)
- **Ripple trim, lift, and extract now preserve their professional editing semantics.** Ripple
  extensions move downstream clips out of the way before consuming source handles; contractions
  close removed time. Lift deliberately leaves a gap, while extract closes it, and both support
  exact multi-clip undo. (`packages/editor-core`)
- **Replacing footage no longer requires destroying the edited clip.** A new reversible
  cross-runtime media replacement operation keeps the clip's effects, keyframes, masks, crop,
  speed, identity, and timeline position while validating the replacement asset and duration.
  (`packages/editor-core`, `engine/python`)
- **Insert and overwrite now work as real three-point edits—even inside a shot.** Commands use
  explicit source and sequence frame domains. Insert deterministically splits footage at the edit
  point and shifts everything downstream; overwrite replaces only destination time. Replace
  derives the required source span while retaining the existing clip and its attached edits.
  (`packages/editor-core`)
- **J-cuts and L-cuts now have linked-media-safe compilers.** The command names the four picture
  and sound clips around an aligned cut; FramePilot proves source linkage and track roles, checks
  audio handles, leaves the picture edit fixed, and moves only the sound boundary. J-cut/L-cut
  direction is semantic, so the model never guesses a positive or negative trim sign.
  (`packages/editor-core`)
- **The agent has its first resolver-gated professional editing tool.** One domain-owned
  `professional_edit` surface handles roll, ripple trim, slide, lift, and extract. The model names
  the editorial intent and frame count; FramePilot resolves “this/here/these” from live editor
  state and lets the deterministic command compiler create the operation sequence. Missing, stale,
  or ambiguous context fails before any operation is emitted. (`packages/ai-sdk`)
- **Source-monitor marks now carry an explicit rational editing clock.** Interaction context v2
  transports the monitor timebase with its playhead and marks across the renderer/main boundary.
  FramePilot validates the clock, frame/seconds agreement, and known media duration before a
  source-domain edit can consume it. (`packages/ai-sdk`, `packages/shared-types`, `apps/desktop`,
  `apps/web-editor`)
- **Professional source edits are now agent-operable end to end.** `professional_edit` adds slip,
  insert, overwrite, and replace while deriving the source asset, source clock, in/out marks,
  selected track or clip, and sequence playhead from live editor state. A mismatched slip source,
  missing marks, or missing monitor fails without emitting operations. (`packages/ai-sdk`)
- **J-cuts and L-cuts now resolve linked edit points instead of guessing.** `TargetResolver` pairs
  picture and sound boundaries only when cut time, track roles, and outgoing/incoming source assets
  agree. The agent can now request a semantic J- or L-cut while the compiler keeps picture fixed
  and moves only sound. (`packages/ai-sdk`)
- **Professional editor runs now share a validated lifecycle vocabulary.** Edit, recipe,
  planned-edit, and agent routes declare how they satisfy understand → resolve → inspect → plan →
  compile → execute → verify → review → repair → finalize. A pure reducer rejects out-of-order,
  cross-run, stale-sequence, inactive-stage, and post-finalize events; repair is the only legal
  loop. (`packages/ai-sdk`)
- **Browser, desktop, and auto-routing now enter edits through one `streamEditorRun` adapter.**
  Edit, recipe, planned-edit, and agent execution preserve their existing event streams exactly,
  while route selection, live controls, and initial cost handoff share one host boundary. A matrix
  test locks legacy and unified patch/outcome/terminal events byte-for-byte. (`packages/ai-sdk`,
  `apps/web-editor`, `apps/desktop`)
- **The editor can now describe its real commands and properties without prompt archaeology.** A
  typed capability registry exposes the 11 professional timeline commands plus implemented motion,
  color, and audio properties with target kinds, units, bounds, keyframe support, compiler,
  verifier, inverse path, operation types, and honest availability. Its values derive from runtime
  editor-core contracts, and drift tests fail when a command disappears, a tool becomes unavailable,
  or an advertised mutation loses its executable chain. (`packages/ai-sdk`, `packages/editor-core`)
- **Unified editor runs now expose a durable stage stream without changing the conversation.** The
  edit, recipe, planned-edit, and agent adapters can publish strictly ordered, serialisable lifecycle
  events beside their byte-identical UI events. Stage logs replay through the same reducer; normal
  runs finalize, while failures and cancellations settle the active stage with a reason instead of
  pretending completion. (`packages/ai-sdk`)
- **Desktop editor stages now survive reloads and process recovery.** Electron main appends canonical
  lifecycle records to the same serialized per-run WAL as stream, effect, patch, and terminal events.
  They are validated during tail replay, ordered before the presentation events they describe, and
  fully flushed before terminal settlement without appearing as duplicate sidebar rows.
  (`apps/desktop`, `packages/ai-sdk`)
- **The Critic can now judge how an edit behaves over time, not only whether its patch is valid.** A
  revision-bound evidence protocol covers representative frames, critical ranges, comparisons,
  scopes, transform/tracker/mask motion, and audio windows. Deterministic review catches black or
  isolated flash frames, illegal scopes/bounds, jerky motion, tracking jitter, clipping, and audio
  discontinuities; stale, incomplete, mismatched, or missing evidence cannot pass. Professional
  command facts choose the windows, including the moved sound boundary of J/L cuts.
  (`packages/ai-sdk`)
- **Temporal review now measures the edit FramePilot actually rendered.** The engine accepts a
  bounded, revision-checked batch against the live working project, compiles it once, and returns
  cached frame metrics, scopes, comparison differences, audio measurements, and stored motion/
  tracker/mask trajectories to the deterministic reviewer. A strict cancelling host client rejects
  HTTP, timeout, and malformed-response failures instead of treating them as evidence.
  (`engine/python`, `packages/ai-sdk`)
- **Editing runs no longer report success before FramePilot checks the changed picture and sound.**
  The shared edit/recipe/planner/agent execution boundary derives review windows from the validated
  before/after timeline, asks the engine for real evidence, and gates completion through the Critic.
  Changes remain staged until that review passes, so missing/failed evidence or Stop cannot commit a
  rejected edit. Durable runs retain revision, exact render settings, request, and decision lineage.
  (`packages/ai-sdk`, `apps/desktop`, `engine/python`)
- **FramePilot can repair one concrete picture or sound failure before giving up.** The repair is an
  ordinary typed, validated timeline patch—not a hidden mutation—and both the original and repair
  stay uncommitted until a second engine review passes. The attempt is hard-capped at one; missing
  evidence, no-op repairs, repeated failure, and cancellation release no patch. (`packages/ai-sdk`)
- **Connect FramePilot to any OpenAI-compatible server.** A new provider —
  **Settings → AI → OpenAI-compatible server** — takes a Server URL and talks to whatever
  is listening there: vLLM, LM Studio, llama.cpp, LiteLLM, a corporate gateway, or a local
  proxy. The API key is optional, since most self-hosted servers do not want one. Unlike
  every other provider it has no default address, so it tells you the URL is missing
  instead of quietly calling somebody else's API. (ADR 0108, `packages/ai-sdk`,
  `apps/desktop`, `apps/web-editor`)

### Fixed

- **Running an AI task no longer eats your machine's memory.** Every tool the AI ran wrote a
  copy of your entire project — including its full undo history — into the app's run log, and
  kept it in memory for as long as the app stayed open. On a project with a long editing
  history that was tens of gigabytes within a single request, freezing the app and forcing a
  restart. The run log now records what ran and how it finished, not a copy of the project;
  a captured real-world case went from 13 seconds of a frozen app and 2.3 GB held per run to
  about a millisecond and a few hundred bytes. (`apps/desktop`)
- **Opening the app is fast again, however many AI runs you have made.** Startup used to read
  and re-parse every AI run in your history — on one machine 1.1 GB across 242 runs — and hold
  all of it in memory for the session. It now checks each run's small summary file, loads only
  a run that was genuinely left unfinished, keeps the 50 most recent finished runs, and clears
  out quarantined evidence after two weeks. Older runs are removed automatically the next time
  you launch. (`apps/desktop`)
- **The AI sidebar stops holding a second copy of the conversation.** Streamed events were kept
  for the whole run after they had already been displayed, and a recovery bookmark was written
  to disk on every single event, stuttering the text as it arrived. (`apps/web-editor`)
- **A wrong provider address now says so, immediately and in plain words.** Pointing the
  app at a server that does not serve the expected route used to show the raw HTML error
  page from that server in the chat, and retry the request several times before giving up.
  Provider failures are now read properly: permanent ones (wrong address, bad key) fail at
  once with the actual reason, and only genuinely temporary ones (rate limits, outages) are
  retried. (`packages/ai-sdk`)
- **An API key set for Ollama is used again.** It was being dropped, so an Ollama behind a
  password-protected proxy could not be reached. (`packages/ai-sdk`)

### Changed

- **A consistency pass on the editor's controls.** Precision controls in the Timeline, Inspector,
  and Settings — keyframe handles, resets, switches — now meet a 24px minimum touch/click target
  without getting visually bulkier. Shared `Switch` and `SegmentedControl` controls replace
  Settings' previous one-off implementations, and caption font selection now uses FramePilot's
  own portaled, keyboard-navigable picker instead of the browser's native dropdown. A button in
  a loading state can no longer be re-enabled by passing `disabled={false}`. (`packages/ui`,
  `apps/web-editor`)
- **Big projects and big footage stay responsive.** A batch of performance work took the
  remaining "whole project" costs out of the paths you touch constantly:
  - **Importing large footage no longer loads it into memory.** A multi-gigabyte camera file
    used to be read into the app whole before being copied into your project, which could
    stall or exhaust it. It is now copied in bounded pieces, so import cost no longer scales
    with how big the file is. (`apps/web-editor`, `apps/desktop`)
  - **Editing stays fast as the timeline fills up.** Every edit used to re-check the entire
    timeline; it now checks only the tracks and cuts the edit actually touched, with the same
    strictness. Dragging and trimming on a dense timeline no longer recomputes every snap
    point on each mouse movement. (`packages/editor-core`, `apps/web-editor`)
  - **Assistant edits cost less on large projects.** Routine edits from the assistant now
    travel as just the change rather than a full copy of the project, and a long run is kept
    as one undo step without rebuilding it after every step. (`apps/desktop`, `apps/web-editor`,
    `packages/editor-core`)
  - **Assistant replies arrive more smoothly.** Saving a run's progress no longer waits on the
    disk for every token; it checkpoints at the points that actually matter for recovery.
    (`apps/desktop`)
  - **The preview does less work on high-refresh displays.** A 120 Hz screen no longer redraws
    a 30 fps project four times per frame, and waveforms are never decoded twice for the same
    footage. (`apps/web-editor`)
  - **Picking an AI provider only loads that provider.** (`packages/ai-sdk`)

### Removed

- **GitHub Models and GitHub Copilot are no longer AI providers.** Both needed a bespoke
  token exchange that nothing else in FramePilot requires, and neither earned the upkeep.
  If one of them was your active provider, the app falls back to the offline mock provider
  — which does not call any model — so open Settings and pick a real one. OpenRouter is the
  closest equivalent if you want an OpenAI-compatible endpoint. `GITHUB_MODELS_PAT`,
  `GITHUB_MODELS_MODEL`, `GITHUB_COPILOT_TOKEN` and `GITHUB_COPILOT_MODEL` are no longer
  read and can be deleted from your `.env`. (`packages/ai-sdk`, `apps/desktop`,
  `apps/web-editor`, ADR 0104)

### Fixed

- **The AI now tells you when it cannot do something, instead of quietly doing something
  else.** A handful of requests used to be "repaired" on their way through: ask for a
  transition of an impossible length and you got a one-frame one anyway; add a stray detail
  to a request and that detail was dropped without a word; ask to punch in on a backwards
  time range and you got a different range. In each case the assistant reported success for
  an edit you had not asked for. Those now come back as a clear, specific reason — which the
  assistant can act on and correct, usually without you noticing. Locked tracks are also
  genuinely locked now: the lock is enforced where edits are actually applied, so the
  assistant (and any future integration) cannot edit through it. (`packages/editor-core`,
  `packages/ai-sdk`, `engine/python`, ADR 0107)

- **Preview and export always reflect your current timeline.** A preview or exported file
  could previously be served from an earlier run's result within the same session, so you
  could make fifteen edits and be shown the video from before them. Renders and exports are
  never reused, and the frames the assistant looks at while checking its own work are stamped
  with the version of the timeline they came from. (`packages/ai-sdk`, ADR 0107)

- **Transcribing one clip no longer wipes the transcripts of the others.** Re-transcribing a
  single piece of footage now replaces only that footage's words, and undo restores exactly
  what was there before. (`packages/editor-core`, `packages/ai-sdk`)

- **Marker-only and transcript-only changes no longer show up as "no changes"** in the review
  panel, and the panel no longer fails to open for projects that have no markers yet.
  (`packages/editor-core`)

### Changed

- **The assistant now runs on LangGraph — and nothing about it should look different to you.**
  The loop that decides what the AI does next (plan → approve → run → verify) used to be a
  hand-written engine of ours. It is now a LangGraph state graph, which means the parts we do
  not want to own ourselves — retries, streaming, provider quirks — come from a maintained
  library instead of our own code. Every decision about _what to do_ is still ours and still
  pure. This was held to a hard bar: nine recorded agent sessions replay through the new
  runtime producing the exact same events, in the same order, with the same ids, as the old
  one. If you notice a difference, that is a bug, not the change. (`packages/ai-sdk`,
  ADR 0099/0102/0103)

- **Every AI provider now runs on LangChain, and the old hand-written clients are gone.**
  FramePilot used to carry its own HTTP client for each provider. Measured against real
  footage on DeepSeek, the LangChain path was faster on every latency figure — including a
  94% better worst case — and it is the only one that can report prompt-cache hits, which is
  what tells you how much of each request you are being billed for twice. There is nothing to
  configure: the switch that used to select between them is gone because there is only one
  now. If you set `FRAMEPILOT_AI_PROVIDER_IMPL`, you can delete it. (`packages/ai-sdk`,
  `apps/desktop`, `apps/web-editor`, ADR 0105)

- **The assistant streams its thinking again on DeepSeek and other reasoning models.**
  Reasoning models spend a while thinking before they answer. That thinking was being dropped
  on the way to the screen, so the panel sat blank — for 11 seconds on average, and sometimes
  the entire turn — and then the finished answer appeared at once. It now streams as it
  happens, which also took time-to-first-word from 11.7s back to 1.5s. (`packages/ai-sdk`)

### Added

- **The AI can now SEE your edit.** A new `get_frame` step renders a single frame of your
  timeline through the same engine as the final export and shows it to the model as a
  picture. This is what lets it check the things numbers cannot describe — whether a caption
  is actually readable against the shot behind it, whether a punch-in cropped someone's
  head, whether a title collides with the footage — instead of reporting work as done and
  leaving you to find the problem. Captions are burned into the frame it looks at, and the
  caption playbook now requires checking cues over at least two different backgrounds before
  calling them finished. Available on vision-capable models; on text-only models the step is
  not offered and the assistant keeps saying plainly when an edit is visually unreviewed.
  (`packages/ai-sdk`, `engine/python`, ADR 0096)

### Fixed

- **Big edits stopped bloating your project — and can be undone again.** Undoing an edit that
  removes something needs a record of what was there, and FramePilot was saving that record
  once per affected clip instead of once per track. Generating captions for a song wrote
  **115 MB** of undo data for **0.25 MB** of actual edit, and because a single edit that large
  is too big to keep, it was thrown away on save — so the one edit you were most likely to want
  back was the one you could not undo after reopening. FramePilot now keeps one record per
  track. The same caption pass measures **39 MB → 0.05 MB**; a real project's full history went
  from **174 MB to 0.5 MB**. Projects that had grown past 380 MB now save at about 1 MB, open
  in milliseconds, and their undo survives a restart. Undo behaviour itself is unchanged —
  every edit reverses exactly as before. (`packages/editor-core`, ADR 0106)
- **A project with a very large edit history opens again instead of crashing the app.** Undo
  history is the one part of a project file that can grow without limit, and a caption-heavy
  project had reached 383 MB of it against under 1 MB of actual content. Opening that project
  needed several gigabytes of memory and killed the app outright — at startup, with only a
  macOS "quit unexpectedly" dialog to show for it. FramePilot now recognises a project whose
  history is past what it can safely load, and opens it **without** that history rather than
  taking the app down: every asset, clip, caption, transcript and marker is preserved, and
  only the ability to undo edits from previous sessions is lost. Saving from the MCP server
  also trims stored undo history to the same budget the app and the editor already used —
  that gap is how the history grew this far in the first place. (`packages/timeline-schema`,
  `packages/mcp-server`)
- **Picking DeepSeek (or most other providers) no longer stops the app from starting.** The
  render engine kept its own, much shorter list of AI providers that had never been updated
  as new ones were added — it only knew Anthropic, NVIDIA and mock. Choosing any of the
  others meant the engine quit the moment it launched, which took editing, rendering and
  captions down with it and left the desktop app unable to reach anything. The engine now
  recognises every provider FramePilot offers, and a name it has never heard of is ignored
  with a warning rather than treated as fatal — it does not call models itself, so an
  unfamiliar name is no reason to refuse to start. (`engine/python`)
- **The assistant panel no longer fills memory with chats you never opened.** Opening a
  project used to read every past conversation's full transcript — every tool result, every
  analysis payload — into memory and keep it there for the whole session, which is what made
  long sessions bloat and eventually stall. The history list now loads only what it shows,
  a conversation's transcript is read when you open it, and idle ones are released again.
  Nothing is lost: they are on disk, and reopening one is instant. Searching history still
  searches everything. (`apps/web-editor`)
- **A long agent run stays smooth to the end.** Each step's row was rebuilding a full text
  copy of its result — including the whole raw payload — on every frame of the stream, for
  every row on screen, whether or not anyone ever pressed Copy. That work now happens when
  you press Copy. (`apps/web-editor`)
- **Short clips can take a transition again.** Dropping a dissolve on a cut between two
  short clips — silence-removal output, a stinger, a quick b-roll cut — did nothing and
  reported an error, because the half-second default was longer than the cut could hold and
  the whole edit was refused rather than shortened. A transition longer than the cut can
  carry is now trimmed to fit, so any duration you ask for lands: as long as you asked for,
  or as long as the shots allow. The same applies when you drag a transition's handle past
  the end of the shot, and to transitions the assistant adds. (`packages/editor-core`,
  `packages/ai-sdk`, ADR 0076)
- **Very short clips get captions.** A clip shorter than the word being spoken over it used
  to come out with no caption at all — the word was judged "mostly cut" and dropped, so
  rapid-fire cuts and slivers left off silence removal played silent on screen while the
  audio kept talking. A word is now kept when it is what you hear for most of the shot, even
  if the shot holds only part of the word. Normal cuts are unchanged: a word barely clipped
  at the edge of a long clip is still dropped rather than shown in full.
  (`packages/editor-core`, ADR 0076)
- **Timelines with lots of captions are responsive again.** Hovering, scrolling, zooming and
  dragging on a project with a few hundred caption cues no longer stutters. The timeline was
  re-deriving the whole project's cut structure once per cut on every one of those
  interactions — hundreds of times over — to decide whether a transition could go there,
  including on caption lanes, which can never take one. It is now worked out once, and
  caption lanes are skipped entirely. The hover highlight also no longer forces every clip's
  thumbnails and waveform to be redrawn. (`apps/web-editor`, `packages/editor-core`)
- **AI usage is reported honestly instead of reading as free.** Runs against
  OpenAI-compatible providers (NVIDIA, Groq, OpenRouter, GitHub Models, Ollama, DeepSeek)
  were shown as "Instant · no AI needed · 0 tokens" even after many model calls, because
  those providers only report token usage on a streamed request when asked to. FramePilot
  now asks. If a provider still reports nothing, the run says so — "usage not reported by
  provider" — rather than presenting a missing reading as a measured zero. (`packages/ai-sdk`)
- **Assistant steps now say what they are actually doing.** A run that loaded four different
  playbooks showed four identical "Load skill" rows; three searches in a row read "Search
  media" three times. Steps are now named by their subject — "Reading the short form pacing
  playbook", "Searching media for harbour at dusk", "Styling captions as neon pop", "Looking
  at the frame at 12.40s" — across every step type. (`apps/web-editor`, `packages/ai-sdk`)

- **Long caption tracks and live AI runs no longer make the editor progressively laggier.**
  The caption editor now keeps only the visible cue rows mounted, same-project agent commits
  reconcile into the open workspace without remounting it, and streamed agent output is delivered
  in bounded batches. Partial Markdown is formatted after it settles, preserving every event while
  preventing a growing conversation from consuming the renderer during multi-step edits.
  Caption sliders now preview locally and commit once per gesture, active preview captions use
  the timeline index instead of scanning the complete subtitle lane each frame, and autosave/agent
  commits retain a bounded newest undo suffix on disk so old multi-megabyte history cannot freeze
  the renderer. The full undo stack remains available for the current editing session.

- **Feature-length projects no longer load entire original movies into the preview compositor.**
  Unproxied video now uses Chromium's streaming media path while bounded proxies retain the
  WebCodecs compositor. Preview segment lookup is logarithmic, caption/effect spans are indexed
  near the playhead, and paused timeline/effect loops stop scheduling at display refresh. This
  removes whole-file CPU/memory growth and whole-timeline per-frame scans without changing edits
  or deterministic export behavior.

- **Long AI edits no longer exhaust Electron memory when reading projects with large undo histories.**
  Model-facing project reads and initial AI requests keep the current editable document but clear
  editor-only history, while the authoritative host retains the undo stack. Durable stream appends
  reuse one validated run index instead of rereading and reparsing the growing WAL for every token;
  legacy oversized logs are quarantined before parsing. Expandable tool details remain bounded
  before IPC/replay, and a disposed renderer detaches once while the host-owned run continues.

- **Vite no longer forces full editor reloads for timeline and workspace helper changes.** Pure
  project/pixel helpers now live outside React component modules, keeping Fast Refresh boundaries
  compatible during desktop development.

- **Lyric-video runs can no longer pass verification with one giant caption block.** Caption
  verification now counts only real caption clips (not titles on overlay tracks), fails when
  retained speech has no cues, rejects paragraph-sized transcript fallbacks, and requires cue
  provenance before reporting success. Agent guidance now treats `add_caption_layer` as one short
  phrase, avoids stacking every animation/style treatment by default, and reports lighting,
  colour, caption readability, typography and motion as visually unreviewed when preview rendering
  is unavailable.

### Added

- **AI-backed Auto Emphasis and a 22-family creative font catalog.** Auto Emphasis now calls the
  provider selected in Settings, validates its structured keyword response against the transcript,
  and feeds those anchors into caption generation and segmentation. Missing, failed, or malformed
  providers fall back to the deterministic local scorer with an explicit UI status. Caption styling
  now offers 22 bundled OFL font families across sans, display, serif, mono and handwritten groups;
  the canonical catalog generates matching web `@font-face` and Python render manifests, and
  templates use a broader typographic palette.
  The same capability is registered for the in-app agent and MCP: the AI can discover valid fonts
  and templates, ground semantic anchors in the actual captions/transcript, and set the complete
  track or per-cue composition—including x/y placement, rotation, size, width, alignment, spacing,
  background and safe area—through validated, reversible caption operations.

- **Captions now compose themselves around meaning—and remain fully editable.** Generate once to
  get natural phrase-level segmentation plus automatic emphasis based on context, pauses, delivery,
  sentence structure, confidence and emotional weight. Emphasized anchor words influence where cues
  and lines break, instead of being enlarged after arbitrary word chunks are already fixed. The new
  **Auto emphasis** action can re-analyze an existing set, while manual keywords, inline rewriting,
  merge, split, timing edits and undo stay available. Select a caption in the Program monitor to drag
  it anywhere, resize its wrap width, rotate it, or double-click its text; alignment, line height and
  safe-area behavior are persisted and match final export. Six production templates inspired by the
  supplied creator/editorial references add semantic-anchor, editorial contrast, compact tier,
  kinetic stack, handwritten and social-headline families.

- **Transcription and captions now behave like a professional editing workflow.**
  Local transcription uses a much stronger multilingual Whisper model with
  word-level DTW alignment, preserving real leading silence and provider
  timestamps instead of guessing. TwelveLabs is now a selectable speech-to-text
  provider that reuses the Media intelligence key, indexes the chosen clip, and
  returns native timed words without silently falling back to another engine.
  The Captions panel opens on **All**, uses the same category filters as Effects
  and Transitions, shows 12 always-readable previews before loading 8 at a time,
  and adapts from four columns to narrower layouts. Keyword emphasis now produces
  visibly different preview and export pixels instead of persisting a no-op style.
  Import-triggered transcription shares its live provider, elapsed time, error,
  and completion state with both transcript surfaces, so opening a panel never
  offers a duplicate Transcribe action. Redundant library helper labels and the
  standalone caption preview are removed, and the application header is slimmer.

- **Transitions are a library now, not a list of seven words.** 77 transitions
  across 7 categories — dissolves, slides, zooms, whips and blurs, ten kinds of
  wipe, glitch, light leaks, ink, liquid, kaleidoscope, and a 3D family with flips,
  cubes, doors, folds and a page turn. There is a **Transitions** tab in the left
  rail with search that understands directions ("left"), feels ("fast",
  "cinematic") and use cases ("social media"), and every tile animates on hover by
  running the transition's *real* renderer — so what you see before you apply it is
  what the export produces. Drag one onto any cut, or click between two clips for
  the same library in a popover anchored to that cut. (`apps/web-editor`,
  `engine/python`, `packages/timeline-schema`.)

- **Transitions can sit before, across or after the cut.** "Centre on cut" — what
  most editors expect — now exists, alongside "end at cut" and the original "start
  at cut", picked from a diagram rather than a dropdown of words. Projects you
  already have are untouched: they were all start-aligned, and they still are.

- **Sound across the cut.** A transition can pair a crossfade, a fade-out-fade-in,
  or an **equal-power** fade with the picture. Equal power is the one that matters
  for music: two clips crossfading on ordinary linear gain sum to an audible dip in
  the middle, and this holds the level steady through the join.

- **The transition inspector only shows controls that do something.** A mosaic has
  a block size; a glitch has intensity, block count, colour split and a variation
  seed; a wipe has an edge softness and no intensity, because a wipe either reveals
  or it does not. Nothing on screen is a knob the export ignores.

- **Suggestions for the cut you are looking at**, each with its reason — "these are
  two halves of one shot", "both shots are short, a fast hit keeps the pace",
  "matches the transition on the cut next to this one". Every suggestion is derived
  from your timeline, so the shelf is always there rather than waiting on an
  analysis you did not run.

- **Favourites, recents, most-used and your own presets.** Tune a transition, save
  it, and it sits in the panel beside the built-in ones. They follow you across
  projects rather than living in the project file.

- **Compare with and without.** Hold a transition off without removing it — every
  tuned value survives, one undo either way — and the timeline draws it dimmed so
  you can see why the cut looks hard.

- **Bulk apply, with the count attached.** Apply a transition to the cuts you have
  selected, to every similar cut on the lane, or to every cut in the project — each
  as one undo step, and each labelled with how many cuts it will touch before you
  commit to it.

- **Right-click a track header for track actions.** There was no way to *delete* a
  track at all — the header buttons only toggle hide/mute/lock, dragging only
  reorders, and Add track always dropped the new lane at the top of the stack. The
  new menu has **Delete track** (it tells you how many items go with it, and one
  undo brings them all back), plus **Add track above** / **Add track below**, which
  put a lane of the same kind exactly where you want it. (`apps/web-editor`.)

- **Add track now offers every kind of track.** The menu had only Video and Audio,
  even though the timeline has always understood text/overlay, caption and effect
  lanes — an adjustment lane to drop effects onto could not be created at all. All
  five are there now, each with the icon its header will carry. (`apps/web-editor`.)

- **Speed can ramp, freeze and reverse.** A clip's speed is no longer one number for
  its whole length: it can follow a **curve**, easing from normal into slow motion
  and back the way a hero shot or a montage needs. Set a clip to **0×** to hold a
  single frame, or to a **negative** speed to play it backwards. Trimming, splitting
  and deleting through a sped-up or ramped clip now works properly — before this, an
  ordinary trim of a 2× clip was refused, and splitting a ramped clip would have cut
  at the wrong frame. Projects you already have are untouched: a clip with no curve
  behaves exactly as it did.

  In the inspector's **Speed** section you get presets, a rate field, a **Reverse**
  toggle and a **Freeze frame** button — and the clip's new length is shown *before*
  you apply it, so you never have to undo a speed change just to find out what it
  did. You can also drive it the other way: type the duration you want and the speed
  follows.

  *Two things to know.* Audio on a ramped clip changes pitch as the speed changes —
  the same limitation constant-speed clips already had — and a frozen frame renders
  silent, because a held audio sample is not sound. The visual curve editor lands
  next. (`packages/timeline-schema`, `packages/editor-core`, `engine/python`,
  `apps/web-editor`)

- **Transitions you can shape.** Every transition now has controls for how it
  behaves, and only the ones that apply show up: **direction** (push, slide and wipe
  can go any of four ways; zoom can go in or out), **intensity** (how far it travels —
  a half-strength dissolve never fully loses the picture), **softness** (how feathered
  a wipe's edge is) and **easing** (linear, ease in, ease out, ease in-out, or a
  smooth curve). **Preview transition** plays the real cut on your real footage,
  starting just before it and running just past, so you can judge the join rather
  than guess. **Apply to selected** copies a transition you have tuned — kind, length
  and all — onto every other selected cut in one undoable step. **Reset look** puts
  everything back. Transitions you already have are untouched: every setting defaults
  to exactly what the app was already doing, so nothing changes look until you change
  it. Changing a transition's type or length no longer discards the settings you
  tuned. (`apps/web-editor`, `engine/python`)

- **Transitions you can see and grab on the timeline.** A transition is now a block
  on the cut that tells you what it is — its name and length when there is room, an
  icon when there is not — instead of an anonymous arrow. Drag either edge and the
  new length is shown while you drag, not after. Zoom out and blocks stay big enough
  to click; two transitions close together can no longer overlap, so you always grab
  the one you aimed at. Right-click a block for **Replace**, quick lengths (Fast /
  Standard / Slow) and **Remove**; lengths the cut is too short to hold are simply not
  offered. The `+` on a cut that cannot take a transition now tells you *why* rather
  than quietly disappearing. And in the transition picker, hovering a kind reveals
  **All** — apply that transition to every eligible cut in the project in one step
  (cuts that already have a transition are left alone), undoable with a single press.
  (`apps/web-editor`)

- **Custom motion curves.** Pick how a keyframe eases into the next one from a menu —
  linear, ease in, ease out, ease in-out, hold — or choose **Bezier** and click *Edit
  curve* to shape it by hand. Drag the two control points (or nudge them with the arrow
  keys) to get a slow start with a hard landing, a move that overshoots and settles, or
  a small wind-up before a push. The graph draws the real curve the export will use, and
  it grows to show overshoot rather than cutting it off at the top. *Reset curve* puts
  it back to the default. Curves you already had are untouched — anything set to Bezier
  before this keeps behaving exactly as it did.

- **Keyframes you can actually grab, on the timeline.** An animated clip now has a
  small diamond button in its corner that opens a **lane for each animated property**
  underneath it — scale on one row, position on another — instead of the single
  anonymous dot that used to mark "something happens here". Each keyframe is a real
  marker you can click to select, shift-click to add to a selection, drag to retime,
  and delete with the Delete key. Hovering one tells you the property, its value, its
  time and its easing. Double-clicking an empty spot in a lane drops a keyframe there,
  holding whatever value the animation already had at that moment — so adding one never
  moves your picture.

  Dragging keyframes snaps to the clip's edges, the playhead, your markers, and
  keyframes in the *other* lanes, so lining a move up with a zoom is easy; hold Alt to
  ignore that. Drag a group and it keeps its spacing, stopping at the clip's edge
  instead of bunching up. Every drag and every delete is one undo press. And dragging a
  keyframe never drags the clip out from under it.

- **Animate a property from the property itself.** The inspector's Transform panel now
  has real fields for **scale, X, Y, rotation and opacity** — until now there were
  none, and the only way to move or resize a clip was to drag it on the picture. Next
  to each one is a **diamond**: click it to drop a keyframe at the playhead, click it
  again to take that keyframe away, and use the arrows either side to jump between the
  keyframes you have already set. The diamond fills in when there is a keyframe where
  you are standing and rings when the property is animated somewhere else, so you can
  see what is moving at a glance. The old "pick a property, type a value, press Add
  keyframe" form is gone.

  Nudging a value does what you would expect from either kind of property: on a still
  clip it just changes the value, and on a clip you have already animated it sets a
  keyframe where the playhead is — and the row tells you it is about to, before you
  commit. Resetting a property clears its animation too, in one undo step.

- **A real scrub bar in the preview, with your cuts marked on it.** It spans the
  full width of the picture, and clicking lands exactly where you clicked instead of
  snapping to the nearest step. Small ticks show where every cut and clip edge sits,
  so you can scrub against the shape of your edit rather than a blank bar; dragging
  snaps onto those points, and holding Alt ignores them. Hold Shift while dragging
  for a fine scrub — the playhead slows to a fifth of your hand's movement, and it
  picks up from where it already was rather than jumping. Arrow keys step a frame,
  Shift+arrows a second, Home and End jump to the ends.

- **The transport now has the controls that were missing.** Jump to previous or next
  **edit point** (`⇧↑` / `⇧↓`) — it stops at every cut and clip edge, including both
  sides of a gap. **Loop** moved here from the view controls, next to play where it
  belongs. And a **monitor volume and mute**, which turns down everything you hear —
  footage and music together — without touching your project's audio levels or what
  gets exported. Your level is remembered separately from mute, so un-muting brings
  back the volume you had.

### Fixed

- **The AI can no longer report an empty media bin for a project full of media.** When a
  model filled an optional filter with an empty string — `list_assets {"kind":"video",
  "folderId":""}` — the tool read `""` as a real folder filter, matched nothing, and
  answered "no assets". The agent then asked the user to import footage that was already
  imported and sitting in the bin. Blank optional selectors (ids, queries, categories) are
  now read as "not provided" across every AI tool, in both the TypeScript and Python tool
  registries, and padded values are trimmed. Invalid input is still rejected as before.
  `list_assets` also now says explicitly when a *filter* matched nothing in a non-empty
  bin, so a narrow search can never be mistaken for an empty project, and
  `discover_caption_styles` treats a blank query as "browse everything" instead of failing
  the call. (`packages/ai-sdk`, `engine/python`.)

- **Program-monitor selection now matches the timeline.** Selecting a text object on
  the timeline immediately shows its editable bounds over the WebCodecs preview instead
  of leaving the object visually unselected. Preview clicks now use deliberate isolation:
  single-click selects the background picture, double-click selects the topmost text
  object under the pointer, and keyboard activation selects the object directly. Picture
  and text selection chrome now uses compact white borders and handles with a dark contrast
  edge, replacing the oversized blue treatment. (`apps/web-editor`, `tests/e2e`.)

- **TwelveLabs can now transcribe audio-only files such as MP3.** FramePilot no
  longer sends every selected asset through TwelveLabs' legacy video-only task
  upload, which reported valid audio as `video_file_broken`. It now uploads the
  file as a typed media asset, attaches it to the index, and polls both stages
  through the existing durable progress job. Timed words are read from the
  indexed asset, existing legacy jobs remain resumable, and **Try again** starts
  a fresh upload after a terminal indexing failure.

- **You can read what FramePilot was thinking again.** Every step of a run showed a
  "Thought for 6s" line with nothing behind it and nothing to expand. The rows were
  real; the thinking was never asked for. Reasoning has to be requested on the wire,
  and the request was going out without that ask, so the model reasoned privately and
  returned none of it. Runs now ask for thinking on the steps that display it, read
  the several spellings different providers stream it under, and a model that cannot
  think is retried without the request instead of failing. A step that genuinely had
  nothing to show no longer leaves a row you can click forever. (`packages/ai-sdk`,
  `apps/web-editor`.)

- **"Thinking…" no longer gets stuck in the middle of a thread.** After FramePilot
  applied an edit mid-run, a thinking row from an earlier step would keep shimmering
  for the rest of the session — two or three of them stacked up in one conversation.
  Applying an edit reloads the project, and the conversation was being rebuilt from
  its last save at that moment, so the last few seconds of the transcript — including
  the event that ends a thinking row, and that step's tool cards — were dropped. The
  transcript now survives that reload intact, and the thread is guaranteed to have at
  most one live thinking row whatever else goes wrong. (`apps/web-editor`,
  `packages/ai-sdk`.)

- **A second thought no longer erases the first.** When FramePilot thought, looked
  something up, and then thought again, the second block of thinking replaced the first
  one — in the first one's place, above the tool cards it actually came after — so the
  reasoning you wanted to read was simply gone. Each block of thinking is now its own
  row, in the order it happened, and you can open any of them. (`packages/ai-sdk`,
  `apps/web-editor`.)

- **The "Generating…" indicator is one thing moving, not three.** It stacked a pulsing
  dot, the label, and a bouncing ellipsis that repeated the "…" already in the label.
  It is now the FramePilot mark itself, breathing beside the status. (`apps/web-editor`.)

- **The on-cut transition popover shows its previews again.** Clicking between two
  clips opened the compact library with every tile collapsed to a dot beside a name,
  and the shelf chips stacked instead of scrolling — the popover borrows the context
  menu's surface, and the menu's "every button is a full-width row" styling was
  flattening the tiles. It now looks and animates like the Transitions tab it is a
  compact copy of. (`apps/web-editor`.)

- **Right-clicking a transition opens a proper menu.** It was asking for a class no
  stylesheet defines, so it drew as loose buttons wrapping over the timeline with no
  panel behind them. It is now a popover: a header showing which transition you
  clicked — running, not just named — then duration and placement as segmented rows
  rather than seven near-identical lines, then the actions. The effect-layer menu had
  the same broken class and is fixed with it. (`apps/web-editor`.)

- **Timeline lanes close up their own gaps again.** Collapsing a lane, reordering
  your tracks, or opening a clip's keyframe lanes changed how tall a row *should*
  be, but the timeline kept drawing every row at the height it started with — so a
  collapsed lane left a band of dead space behind it, and a reordered stack could
  end up with lanes drawn on top of each other. Rows now re-flow the moment a height
  changes, and each track's header sits exactly level with its lane instead of three
  pixels above it. (`apps/web-editor`.)

- **Drag-selecting on the timeline picks the lanes you actually dragged over.** Once
  a project had an effect lane — or a collapsed lane, or a clip with its keyframe
  lanes open — the rubber-band box was measured against an average lane height
  instead of the real ones. A box drawn over the audio lane quietly grabbed the
  video clips above it, and with a few of those lanes stacked up the box stopped
  catching anything at all. Bands are now hit-tested against where the lanes really
  are, at every zoom and lane size. Dragging across an effect lane also selects the
  effects on it, which it never did before. (`apps/web-editor`.)

- **Select all, then Delete, now clears the timeline — clips included.** ⌘A/Ctrl+A
  selects every clip *and* every effect, but Delete only ever removed the effects and
  left every clip sitting there. Both go now, in a single step that one undo brings
  back. Clicking a single clip (or a single effect) still means just that one thing,
  so Delete never takes something you did not have selected.
  (`apps/web-editor`.)

- **Rotated and faded clips now look right in the preview.** If you animated a
  clip's rotation or opacity, the exported video had it but the preview did not —
  the picture sat there flat and fully opaque, so there was no way to judge the
  effect without exporting. Both now show in the monitor, turning the same
  direction and fading by the same amount as the finished render.
  (`apps/web-editor`, revamp Phase 3.)

- **You can pose a clip directly on the picture again.** Click the preview to select
  the clip you can see, then drag it to reposition, pull a corner to resize, or use
  the new round handle above the box to **rotate** it — with the angle shown live as
  you turn. Dragging snaps to the frame's centre, edges and rule-of-thirds lines, and
  a guide line appears to show which alignment it found; hold Alt to ignore them.
  Hold Shift to keep a move on one axis or to rotate in 15° steps, and use Reset to
  put position, scale and rotation back to normal. These controls existed in an
  earlier version of the preview and had been missing since the monitor was rebuilt.

- **The inspector now shows only what the selected clip can actually accept**, and it
  remembers how you like it. Sections you collapse stay collapsed — including when you
  click a different clip, which previously sprang them all open again. Audio only
  appears for clips on tracks that carry sound, Text only for text clips, and
  Transition only when you have a single clip selected. New buttons at the top of the
  panel **copy** a clip's whole look and sound, **paste** it onto another clip,
  **apply** it across everything you have selected, or **reset** it all — each as a
  single step you can undo in one press. Selecting several clips at once now shows an
  em-dash for anything that differs between them instead of quietly showing you the
  first clip's value. Every property and every section also gained its own small reset
  button, which appears when you hover the row.

### Changed

- **The picture is now the biggest thing in the monitor.** The chrome wrapped around
  the preview canvas was costing about 121 pixels of height before the footage got a
  single one — on a shorter window with the timeline open, the picture was getting
  less than half of its own column. There is now one slim 28-pixel band above the
  picture (Source/Program tabs and view controls) and one below it (the transport),
  and the canvas keeps everything else. Portrait and square projects benefit the
  most. Applies to all three monitors, so nothing looks out of step.
  (`apps/web-editor`, revamp Phase 1.)

- **WebCodecs is now the sole program-monitor engine.** The canvas compositor owns
  the complete monitor shell and action controls:
  orientation, compare, loop, grid, safe area, fit/zoom, fullscreen, frame stepping,
  seeking, and timecode remain available throughout editing. Its frame contains
  against both monitor dimensions at the exact project aspect, including live portrait ↔
  landscape changes, and effect layers are pixel-verified on the product path. The obsolete
  Settings toggle and legacy selection/fallback branch are removed. Decoder errors now stay
  visible in the monitor while failed sources retain their timeline duration as gaps, and the
  scrubber occupies a full-width row above the centered transport controls instead of being
  squeezed into the right column. (`apps/web-editor`, ADR 0052.)

- **The context meter now knows ~275 models instead of two dozen.** Model capacities are
  generated from the vendored models.dev catalog
  (`packages/ai-sdk/model-capabilities/models.json` → `model-catalog.generated.ts`) rather
  than hand-maintained, so picking a newly released model shows its real window instead of
  the provider's assumed floor. Ids are matched on the model name alone — the `vendor/`
  prefix and any `:tag` suffix are dropped — so `zhipuai/glm-5v-turbo`, `glm-5v-turbo`, and
  `glm-5v-turbo:free` resolve to one entry whichever provider serves it. Refresh the
  catalog and run `pnpm --filter @framepilot/ai-sdk generate:model-capabilities`; a test
  fails if the committed module is stale. (`packages/ai-sdk`.)

- **Live AI activity now sits with the composer instead of occupying the sidebar header.**
  Thinking, tool, editing, and verification phases use a compact animated activity line
  beside the controls that can stop or steer the run. Each historical thought remains
  independently settled as **Thought for Ns** when a later step starts thinking.
  (`apps/web-editor`.)

- **The active AI plan is now a compact header accordion.** The latest plan remains docked
  above the activity stream during long runs and resets collapsed for each new run. Its
  collapsed preview shows the current or most recently settled scheduler task and progress
  count; expanding reveals concurrent work and the full settled ledger. A separate plan
  ledger is shown only when scheduler tasks are absent, avoiding duplicate checklists. The
  controls preserve keyboard, focus, and screen-reader behavior.

- **The AI activity stream was redesigned around a single run thread.** What the
  assistant is doing now reads as one continuous sequence — every step (thinking,
  each tool, the plan, timeline actions, progress) hangs off one spine with a status
  marker, rather than a stack of separate rows. Each row leads with one icon instead of
  three, and its details/copy actions stay out of the way until you hover or tab to it,
  so a fifty-step run scans as a quiet list. Only steps that need attention get a
  symbol: a finished step is a small dot, a warning or failure keeps its glyph, so the
  one thing that went wrong is findable. Runtimes use fixed-width digits and no longer
  shift as they tick. Proposed edits are now the only thing on screen with real weight —
  a coloured edge showing whether they are open, applied, refused or broken, one filled
  Accept button, and **A / R / P** shortcuts for accept, reject and preview while the
  card has focus (shown on the buttons). Error notices lost their full red wash for a
  quiet red edge, and a change's clips, tracks and files are now told apart at a glance.
  (`apps/web-editor`.)

### Added

- **Effects are now their own timeline layers, with 72 of them.** An effect no longer
  belongs to a single clip: you place it over a stretch of the edit and it restyles
  everything visible beneath it for exactly that long — across cuts, over several clips,
  or over just part of one. Drag its edges to change how long it runs, move it to
  re-time it, stack two for a combined look, switch one off to compare, or delete it.
  Every change is one undo.

  The catalog covers all twenty families: blur and focus, glow and bloom, light leaks and
  lens flares, film and cinematic looks, retro and vintage, VHS and analog, glitch and
  digital corruption, shake and impact, zoom and directional moves, chromatic separation,
  dreamy and soft, distortion and warp, pixel and halftone, grain and physical wear,
  party and neon, comic and stylised, edge and outline, fisheye, flash and strobe, and
  mirror and split. Every effect has an intensity dial, so "less of that" always works,
  and the ones with their own controls expose them when you select the layer.

  The AI assistant can do all of it too — find an effect by what you describe ("make it
  look like old tape", "censor that"), place it, retime it, retune it, stack it, switch it
  off, or remove it — and it drives the exact same machinery you do, so an AI edit and a
  hand edit land in the same place.

  Browsing is built for finding things: a category rail for all twenty families, plus
  Recommended, Popular, Favourites and Recently used. Search understands what you'd
  actually type — "vhs", "teal orange", "8mm", "censor" — not just our names for things.
  Every effect has its own thumbnail, and hovering one plays the real effect so you can
  see what you're about to get before you commit to it.

  (`packages/timeline-schema`, `packages/editor-core`, `packages/ai-sdk`,
  `apps/web-editor`, `engine/python`. Project files move to schema v13; older projects
  open unchanged. See `docs/adr/0088-effect-layers-schema-v13.md`.)

- **⌘A / Ctrl+A now selects every clip on the timeline.** Pressing it while the timeline
  has focus selects all clips in one go — so Delete, Duplicate, or an AI edit can act on
  the whole sequence — instead of the browser highlighting the page's text. Outside the
  timeline (the AI panel, the inspector, any text field) it still selects text as usual.
  (`apps/web-editor`.)

- **The AI composer shows how full the current request is.** One quiet figure sits
  immediately left of Send/Stop — `17K/1M`, what this request occupies over the model's
  window — and hovering or tabbing to it explains the rest: how much room is left, how
  much is held back for the reply, and when older conversation was last compressed (only
  if it ever was). The capacity is the selected model's real window, so switching model in
  Settings changes it. The figure starts from the assembled-request estimate (tool schemas
  included), is labelled an estimate until the provider reports a real count, and stays
  separate from cumulative run-cost telemetry. It dims while a request is in flight and
  never animates when the assistant is idle. Crucially, the tooltip says in plain words the
  thing that was worrying people: **a number that moves is not lost memory.** FramePilot
  pulls in different project information from one request to the next and compresses older
  conversation as a chat grows; your project memory and the decisions the assistant has
  committed to stay saved through all of it. (`packages/ai-sdk`, `apps/web-editor`,
  ADR 0078, ADR 0080.)

### Fixed

- **Preview playback no longer flashes black or makes the timeline playhead jump on mixed
  stock footage.** The WebCodecs clock now advances continuously through video-only clips,
  stills, and gaps while scheduling audible clips at their real timeline positions. The
  monitor, keyboard shortcuts, timeline, and separate music bus share one transport state;
  wrong-segment decoded frames are never painted, the canvas owner is isolated from per-frame
  React renders, repeated 24/30/60 fps source frames are reused instead of repainted at the
  display's 120 Hz refresh rate, and the canvas stays GPU-backed. The playhead moves outside
  React and snaps its 1px line to physical pixels instead of shimmering between them. Real-Chrome coverage now
  samples actual canvas pixels and monotonic time across audible/video-only B-frame footage,
  images, gaps, music, rapid cuts, and scrubbing. (`apps/web-editor`, ADR 0052.)

- **Agent runs now continue unfinished plans and cannot pass a failed acceptance check.**
  If the model stops calling tools while a committed deliverable is pending, FramePilot
  gives it one bounded mutation-only continuation focused on that step. Final success now
  requires a reconciled plan, traceable applied work, and passing deterministic checks;
  explicit requests such as a “30-second video” are verified against that duration instead
  of allowing a valid six-second fragment to report “all checks passed.” Partial safe edits
  stay reviewable, but the run ends honestly when the objective remains incomplete.
  (`packages/ai-sdk`, ADR 0087.)

- **AI chat and context stay stable while editing elsewhere.** Switching between AI,
  Inspector, and Transcript keeps the same sidebar instance, active run, conversation, and
  draft alive. The context figure is now owned by the primary request for the latest user
  message, so internal classification, planning, tool, and repair prompts no longer make it
  fluctuate. `glm-5v-turbo` now resolves the verified models.dev limits through qualified
  or slash-free ids: 200K context and 131,072 output tokens. (`packages/ai-sdk`,
  `apps/web-editor`, ADR 0087.)

- **A provider outage no longer arrives as "Done — no further edits."** When an AI provider
  drops a request *after* it has started responding — an overloaded or rate-limited gateway,
  a truncated stream — it reports that inside the response body. FramePilot skipped those
  frames, saw a reply with no words and no edits in it, and read that silence as the model
  saying it had nothing to add: the run closed with "Done — no further edits.", a
  "Instant · no AI needed" tag, and a timeline nothing had touched. Such a reply is now
  recognised for what it is and retried automatically; a request that still can't be
  answered says so, with a Retry button and the real reason. Edits from earlier steps of the
  same run are kept, not discarded. (`packages/ai-sdk`, `apps/web-editor`.)

- **A run that ends without changing anything now always says why.** A run whose work could
  not be verified used to settle as failed while showing nothing but a Retry button, so the
  only account of it was whatever the assistant happened to say before it stopped. The
  outcome is now stated in the conversation: nothing was applied, the timeline is unchanged,
  and what to try next. (`packages/ai-sdk`.)

- **An interrupted run whose checkpoint no longer matches the project stops honestly
  instead of quietly starting over.** If the project changed enough that a resumed run's
  saved edits can no longer be replayed, the run now pauses for reconciliation and keeps
  the interrupted run's applied edits for review — it no longer restarts from scratch
  against a project state the interrupted run never saw. The warning shown for this case
  now says "pausing for reconciliation" instead of the old, no-longer-accurate "starting
  over." (`packages/ai-sdk`, ADR 0081.)

- **A legacy (pre-v2) checkpoint operation missing its revision no longer fails to
  migrate.** `migrateWorkingState` computed a safe fallback revision for an old
  operation record that never carried one, but never wrote it back onto the migrated
  record — so that operation silently failed schema validation and the whole checkpoint
  was dropped as unparseable instead of being recovered. (`packages/ai-sdk`.)

- **A run that paused before any edit was attempted no longer shows two contradictory
  notices.** An empty drafted plan, a stale resume checkpoint, or another pre-turn
  integrity pause used to show its own specific explanation and then, immediately after,
  a generic "this run reviewed the footage but never made a change" notice — which was
  also factually wrong in this case, since no turn had run yet. Only the specific,
  accurate explanation is shown now. (`packages/ai-sdk`.)

- **Beat-synced montages now cut on every drum hit and still fill the music.** Asking for a
  tight, beat-driven recut previously ran into three separate walls: a montage that reached
  the end of the song was rejected as "off-grid", the music bed's own placement could never
  satisfy the beat rule, and a long recut came back as "model response was not valid JSON"
  because the reply was truncated mid-way. FramePilot now holds only the cuts you actually
  perceive — interior picture cuts — to the detected onsets, and lets the opening and the
  final frame sit where the edit needs them. A cut landing a couple of frames off a real hit
  is snapped onto it instead of throwing the whole proposal away, and a cut with no hit
  nearby is refused with the exact onset time to use. Splits and trims are held to the same
  standard as newly placed clips, so reusing one clip several times at different in-points
  stays in time. Cutting to music placed in the same step is now checked rather than silently
  accepted — the cause of montages whose clips were spaced uniformly instead of on the beat.
  Long proposals get the room they need, so a 30-second cut-per-hit edit no longer truncates.
  (`packages/ai-sdk`, ADR 0086.)

- **Multi-stage planned edits now keep their assembled cut through final polish and
  verification.** Later transition, grade, and keyframe steps receive the clip ids created
  by earlier validated assembly instead of the original empty timeline. Compilation adds a
  final combined assembly and verification when a model-authored plan omits them, and each
  verification resolves the correct ancestor edit. Schema-valid JSON wrapped in short
  provider prose can be recovered without accepting arbitrary text. If a post-assembly
  refinement after a verified checkpoint still exhausts its bounded attempts, FramePilot
  preserves and re-verifies the earlier valid edit, marks the skipped refinement as a visible
  warning, and reports why; mutations without a verified checkpoint still fail closed.
  (`packages/ai-sdk`, `apps/web-editor`, ADR 0085.)

- **Planned montage proposals now distinguish media assets from timeline tracks before
  assembly.** EditProposer receives exhaustive, separately named asset and track identity
  catalogs, and the driver validates the complete operation batch against the working
  project before accepting the task. Missing references, overlaps, ranges, and other
  project-semantic failures receive actionable bounded correction feedback; invalid batches
  cannot reach dependent assembly or verification. Assembly retains independent validation
  and now reports its actual issue instead of an “Assembled patch” success-shaped summary.
  The correction ceiling is three total attempts so an empty response followed by a
  distinct invalid-reference response can still recover without an unbounded loop.
  (`packages/ai-sdk`, ADR 0084.)

- **A planned mutation can no longer complete successfully after proposing zero edits.**
  Empty `propose_edit` output now receives bounded, feedback-guided correction attempts;
  an exhausted empty response fails the exact mutation task and prevents dependent patch
  assembly or verification from running. Desktop durable terminal state therefore records
  failure instead of `completed_no_changes` for an unbuilt montage. (`packages/ai-sdk`,
  `apps/desktop`, ADR 0083.)

- **Planned edits no longer fail at patch assembly when the Planner omits a duplicate
  upstream reference.** The validated task DAG now owns both scheduling and pure-leaf data
  bindings: compilation derives missing bindings from declared dependencies and rejects
  conflicting references before execution. Patch assembly also supports ordered fan-in
  from multiple operation-producing dependencies. The reported montage shape now runs
  through proposal, assembly, validation, and verification with no explicit `from` field.
  (`packages/ai-sdk`, ADR 0082.)

- **AI edits now stop safely if the run forgets what it committed to.** FramePilot used
  to show “could not confirm what this run committed to” and then continue applying and
  verifying edits anyway. Objectives and plans are now persisted before mutation, every
  operation is linked to its plan and decision with retry protection, and completion is
  allowed only after the committed deliverables reconcile with verification evidence.
  Missing, stale, mismatched, or unrecoverable run state blocks later tool calls, preserves
  existing edits for review, and ends honestly as failed instead of claiming all checks
  passed. The causal ledger now survives durable replay and Resume, and a development
  inspector exposes its stage, version, plan, decisions, operations, verification, and
  blocking diagnostics. (`packages/ai-sdk`, `apps/desktop`, `apps/web-editor`, ADR 0081.)

- **Reading the project and browsing the media bin no longer flood the assistant with
  waveform numbers.** Both reads returned each asset's engine-derived render data — the
  proxy path, the thumbnail paths, and `peaks`, one number per waveform bucket, so a
  single minute-long clip is hundreds of them and a real bin is tens of thousands. None of
  it is anything the assistant can reason with (it never draws a waveform or opens a
  proxy — the timeline and player read those straight from the project), but it filled the
  space where the asset ids should have been, both in what the assistant kept from the read
  and in the result popup you can open on the step. Those reads now return just what
  identifies a clip: id, file, kind, duration, and folder. (`packages/ai-sdk`,
  `engine/python`.)

- **One failed step no longer throws away the whole edit.** When a step in a planned edit
  failed — a footage read that errored, an analysis the media could not support — the run
  reported "The planned edit could not complete" and abandoned everything else it had been
  asked to do, including the grade and the pacing, which never depended on that step.
  Analysis steps are evidence-gathering: if one cannot answer, the rest of the plan now
  continues with less evidence rather than none of the work, and the failed step is still
  shown for what it was. Steps that change something (a render, an export) keep the strict
  rule — anything built on a change that never happened still stops. (`packages/ai-sdk`.)

- **Plan steps no longer go out missing the detail they need to run.** Steps like "survey
  the on-screen content" or "walk this footage" were being planned without the search text
  or the clip they were about, then failing — because when FramePilot draws up a plan it
  was shown only each tool's name and what it does, never what that tool needs to be given.
  It now sees the required and optional inputs for every tool and is told to fill them from
  the request and the project. A step that still arrives incomplete is caught before it is
  sent anywhere, reported in one line ("search_visual needs query"), and the rest of the
  plan continues. (`packages/ai-sdk`.)

- **A failed edit now says which step stopped it and why.** Every failure read "The planned
  edit could not complete" — the same sentence for a rejected proposal, a missing detail
  and an engine that was not running — and the reason FramePilot already had was thrown
  away. It now names the step and the reason: *The planned edit stopped at "Compose the
  montage": …*. (`packages/ai-sdk`.)

- **A rejected engine request no longer echoes your whole project back into the chat.**
  When the media engine refused a malformed request it quoted the entire request body in
  its error, and that body contains the project document — every asset's waveform data,
  thousands of numbers per clip. All of it landed in the step's result, in what the
  assistant remembers, and on screen. Engine errors are now reduced to the sentence that
  matters and hard-capped, the waveform/proxy/thumbnail data no longer goes to the engine
  at all (it re-derives everything from the file itself), and a long step result is folded
  behind a single line — "Output · 1,284 lines · 48 KB" — that opens when you want it and
  stays capped when open, with Copy giving the untruncated text.
  (`packages/ai-sdk`, `apps/web-editor`.)

- **Silent footage no longer ends the whole edit.** Ask for a beat-synced cut over stock
  or drone clips — most carry no audio track — and the run stopped dead at "The planned
  edit could not complete", throwing away the grade, the pacing and everything else that
  had nothing to do with the music. Two things were wrong. Beat detection on a clip with
  no sound reported a wall of raw ffmpeg output (the file's stream dump followed by
  "Output file does not contain any stream"), which told neither you nor the assistant
  anything useful, so it would try the same clip again. And "this clip has no beats" was
  treated as a broken tool rather than an answer, which is what killed the run. Now: the
  step reports "*clip.mp4* has no audio track, so there are no beats to detect. Run beat
  detection on a music or dialogue asset instead", marks itself a warning rather than a
  failure, and the rest of the edit carries on without a beat grid instead of being
  abandoned. Beat detection with no clip named also reaches for your music track first
  rather than whatever happens to sit at the top of the bin. Genuine decode failures are
  still reported in full, still stop the run, and are shown as a plain sentence instead
  of the engine's raw JSON. (`engine/python`, `packages/ai-sdk`.)

- **The assistant no longer starts over mid-task.** If a step somehow lost track of the
  goal or of what to do next, it used to go quiet about it and the assistant would
  compensate the only way it could — re-reading the timeline, re-browsing your media,
  re-finding the beats and re-proposing a plan it had already committed to. FramePilot now
  checks before every step that the goal, the next action and the current version of your
  project are all still there, restores what it can work out for itself, and tells you
  plainly when it cannot rather than quietly beginning again. (`packages/ai-sdk`.)

- **The AI no longer re-analyzes work it has already done.** Within a single request the
  agent could re-detect the beat, re-index media, re-browse the media bin and re-map
  footage after every applied cut — worst on beat-synced montages, which apply one cut per
  beat. Two internal tables that decide what a run remembers had fallen behind the tool
  registry, and anything missing from them defaulted to "record nothing, and discard it on
  the next edit". `detect_beats` was missing from both, so the beat map was forgotten the
  moment the first cut landed. Every tool is now classified explicitly, with a test that
  fails the build if a new tool is left unclassified, and results are only discarded by the
  operations that actually invalidate them — adding a clip no longer expires the media bin.
  (`packages/ai-sdk`, ADR 0079.)

- **Long AI requests re-billed their own instructions on every turn.** The agent contract,
  the committed plan and any loaded expert playbooks are identical for the whole run, but
  they were sent after the timeline snapshot — which changes with each edit — so prompt
  caching could never reuse them and per-turn context size fluctuated. They now precede the
  changing content with an explicit cache boundary. (`packages/ai-sdk`, ADR 0079.)

- **AI requests now keep one provider and recover across planner boundaries.** Model-tier
  routing and its Settings/environment configuration have been removed; the selected
  provider now owns classification, planning, editing, and repair for the whole request.
  Unsupported bounded plans continue through the general agent with cancellation,
  controls, context, and cumulative usage intact. Multi-hour semantic context is sampled
  across the full timeline, and Ollama retries once without `temperature` only after an
  explicit compatibility rejection. (`packages/ai-sdk`, `apps/web-editor`, `apps/desktop`,
  ADR 0078.)

- **AI media-bin browsing now sees the assets visible in the editor.** The asset
  panel reads the editor's live working store, while the AI request could briefly
  use an older app-level project snapshot during import/persistence. In that window,
  `list_assets` reported an empty bin despite visible thumbnails. AI requests now use
  the same live timeline, asset, folder, marker, transcript, and history snapshot as
  the editor. The snapshot is captured again at the instant the turn starts (including
  Cmd+K sends between React commits), and desktop re-validates it against the
  authoritative project revision before use.
  (`apps/web-editor`)

- **Beat-sync requests now analyze before placing clips.** They previously entered the
  generic sequential agent loop, which could start assembling or styling a timeline
  without a settled beat/scene evidence set. The command router now sends explicit
  music/beat synchronization through the bounded planned-edit graph: independent beat
  and footage analyses settle first, then scoped `add_clip` calls become one validated,
  reversible patch. When an `add_clip` proposal misses the mapped detected-onset grid,
  the runtime rejects it and uses its single bounded repair attempt instead of applying
  an almost-synchronized edit. A regression covers that repair, non-uniform onsets, and
  varied clip durations on their exact boundaries. (`packages/ai-sdk`)

- **Captions now land where the words actually play, not where they were spoken.**
  A transcript's timestamps belong to the original recording; a clip's belong to
  the edit. Nothing in the codebase held that distinction, so captions were placed
  at source timestamps — correct on an untouched timeline, and wrong from the
  first cut onward on every real edit. After a ripple delete, speech from 197s of
  the camera file was captioned at 197s on a 92-second sequence. It was invisible
  in testing because the two timebases coincide until something is cut, and every
  operation reported success. Captions are now derived by mapping each word
  through the clips that actually play: words in deleted footage are dropped, the
  survivors move with their footage, and no cue may span a cut — including where a
  ripple delete made two unrelated ranges visually adjacent. **Existing captions
  are not silently trusted**: cues generated before this change report unknown
  provenance until regenerated. (`packages/editor-core`, `packages/timeline-schema`,
  `packages/ai-sdk`, `apps/web-editor`, schema v12, ADR 0076.)
- **A transition can no longer be "added" where there is no cut.** `add_transition`
  stamped its effect onto whatever clip id it was given, without checking that the
  two clips were adjacent, on the same track, or in that order — so a transition
  asked for at a narrative pivot in the middle of a continuous clip applied
  cleanly, reported success, and rendered nothing. Requests are now checked against
  the real cuts, and a refusal explains what to do instead. (`packages/editor-core`,
  ADR 0076.)
- **The AI can no longer report unverified work as done.** It had no tool that
  could contradict a completion claim, so "the operation returned applied" was the
  only evidence available for statements like "captions are in place". New
  `verify_captions` and `verify_transitions` tools read committed timeline state
  and report concrete problems — cues out of sync, over deleted speech, across a
  cut, or left stale by a later edit; transitions with no cut beneath them or
  naming the wrong clip. The agent must run them before claiming either is
  finished, and say "applied but not verified" when it has not.
  (`packages/ai-sdk`, ADR 0076.)

### Changed

- **The AI reads the timeline mapping instead of calculating it.** New
  `get_timeline_map`, `map_time`, `get_mapped_transcript` and
  `list_edit_boundaries` tools expose the engine's own source↔sequence timing, and
  the agent contract now forbids converting between the two timebases by hand —
  the arithmetic is unverifiable in reasoning text and breaks silently on speed
  changes, reused ranges, and any edit made after the sums were done. The contract
  also states the order the work has to happen in (cuts, then captions, then
  styling, then transitions), because captions built before the cuts settle
  describe footage that is about to move. (`packages/ai-sdk`,
  `engine/python/framepilot_engine/ai_tools`, ADR 0076.)
- **Transcripts record which asset they came from.** `POST /transcribe` and the
  unified analyze pass now stamp the asset onto every word, so a project with two
  camera files no longer has an ambiguous transcript. Existing single-asset
  projects are attributed automatically on open; multi-asset ones are left
  unattributed rather than guessed at. (`engine/python/framepilot_engine/service.py`,
  schema v12.)

- **A running AI edit can no longer suddenly switch to an empty new chat.** Desktop
  auto-commits refresh the authoritative project and remount the editor so the timeline
  reflects each accepted change. Conversation hydration restored the records but not the
  active selection, so the durable run kept streaming into its original record behind the
  welcome screen. Recovery now reselects the live run's owning conversation before it
  consumes more events. The related detached-run path is hardened too: the sidebar stays
  attached (and can re-attach after teardown), and Stop retains authority over the actual
  host run instead of becoming a silent no-op. (`apps/web-editor`)

- **The AI editor no longer forgets what it already worked out.** On a longer video the
  agent could spend a whole run circling — re-reading the same transcript, re-mapping the
  same footage, re-deciding the same cuts, announcing it was ready to edit — and finish
  without touching your timeline. Two of its own mechanisms were working against each
  other: one deleted a result from its memory and told it to read the thing again, and the
  other answered that re-read with "you already have this" while handing back nothing. It
  had no way to get back to its own findings, so it started over, forever.

  The agent now keeps a durable record of the run — what it learned, what it decided, what
  it has already applied, and what is left — that survives every step, and any earlier
  result stays retrievable instead of being thrown away. It also notices when it is
  repeating itself in different words, and switches to making the edit rather than
  gathering more. Cutting a clip no longer makes it forget the transcript, because a cut
  cannot change what was said. If a run genuinely cannot finish, it tells you plainly
  instead of ending quietly with an untouched timeline. (`packages/ai-sdk`, ADR 0075)

### Added

- **Captions are now editable text.** Click any caption in the Captions panel and type.
  Fix a word the transcription got wrong, reword a line so it fits the frame, or add a
  line break exactly where you want one — and it stays put. Previously a caption's words
  were read straight from the transcript every time, so there was nowhere for an edit to
  live: the only way to change a caption was to change the transcript, which changed
  every other caption over the same words. Each edit is a normal undo step, and what you
  type is exactly what exports. (`apps/web-editor`, `packages/editor-core`,
  `packages/timeline-schema`, `engine/python`)

- **Split and merge captions.** Every caption row has **Split** (cuts at the playhead,
  giving each half its own words) and **Merge** (joins it with the one after it). Between
  those and inline editing, you can shape a generated caption set into exactly the one you
  want without regenerating. (`apps/web-editor`)

- **A caption style now applies to the whole set.** Pick a template and every caption
  changes at once — one action, one undo. Size, colour, and position still adjust the
  selected caption only, and the panel says which is which, so a caption you have
  hand-tuned survives a change of template. Previously the template had to be applied to
  each caption individually. (`apps/web-editor`, `packages/editor-core`,
  `packages/timeline-schema`, `engine/python`)

- **Emphasised keywords finally show up in your export.** Type words into
  **Emphasise words** and they are styled in the render, not just previewed in the panel.
  (`apps/web-editor`, `packages/timeline-schema`, `engine/python`)

- **See your captions before you commit to them.** The Captions panel previews the exact
  cues Generate will produce, using the same settings, so you can try a different cue
  length and see the result before anything touches the timeline. **Cue length** offers
  *Match the template*, *Short & punchy*, *Full subtitles*, and *One word at a time*.
  (`apps/web-editor`)

- **New Transcription panel — read everything that's said, clip by clip.** The header has
  a new **Transcription** button (next to Footage understanding) that opens a panel
  showing your transcript grouped by the footage it plays over, in timeline order.
  Click any timecode or word to jump the playhead there, watch the spoken word light up
  during playback, search what was said, and copy a clip's text. Audio/video with no
  words yet is listed with a **Transcribe** button, and words that no longer sit over any
  clip are shown as such rather than pinned to the wrong take. (`apps/web-editor`)

- **Hosted transcription now handles long clips and multiple API keys.** Audio/video
  longer than 30 seconds is automatically split into 30-second windows before it's sent
  to the hosted provider (Groq/NVIDIA) and stitched back into one transcript on the
  original timeline — no more oversized uploads on long recordings. And the
  speech-to-text key field accepts a **comma-separated list of keys**: if one is
  rate-limited or revoked, transcription rolls over to the next automatically.
  (`apps/desktop`, `packages/ai-sdk`, `engine/python`)

- **Transcription can now run automatically on import.** Settings → AI → Speech-to-text
  has a new **Transcription** choice: *On demand* (the default — transcribe from the
  Transcript panel or when the AI needs it) or *Automatically on import*. In the automatic
  mode, importing audio/video establishes the project transcript from the first clip using
  your selected provider — non-destructive, so importing more footage never overwrites an
  existing transcript. Desktop only. (`apps/web-editor`)

- **You can now set the speech-to-text model for hosted transcription.** Settings → AI →
  Speech-to-text shows a **model** field for Groq / NVIDIA next to the API-key field;
  leave it blank to use the provider default (e.g. `nemotron-asr-streaming` for NVIDIA).
  The chosen model is used by both the manual Transcribe button and the AI agent.
  (`apps/web-editor`, `apps/desktop`, `packages/ai-sdk`, `packages/shared-types`)

### Fixed

- **AI tasks no longer stop when the panel remounts or the project view refreshes.**
  The panel previously treated ordinary interface cleanup as if you had clicked Stop,
  which could cancel a healthy edit immediately after it changed the timeline and leave
  the replacement panel showing “Generating.” Durable tasks now keep running through
  panel/tab/navigation lifecycle changes and reconnect from their saved cursor. Only an
  explicit Stop or dismissed question can be recorded as cancellation; timeouts,
  failures, shutdowns, and interrupted restarts keep distinct, visible reasons. Long
  streams also checkpoint snapshots periodically instead of rewriting a full snapshot
  for every token, and exact duplicate events are ignored. (`apps/web-editor`,
  `apps/desktop`, `packages/ai-sdk`)

- **The assistant now commits to an edit instead of researching forever.** Asking for a
  big change — "cut this to a minute with captions and transitions" — could send it into
  a loop: reading the transcript, mapping the footage, and drafting the same plan over
  and over, minutes at a time, then finishing without touching your timeline. It now has
  a fixed budget for looking before it acts, and once that is spent it makes the best
  edit its evidence supports. Every edit it lands renews the budget, so long multi-step
  jobs still get to study each step properly. (`packages/ai-sdk`)

- **A run that changes nothing now tells you.** Previously the worst case was also the
  quietest: if the assistant gave up without ever attempting an edit, it finished
  looking like a normal run that happened to produce no changes. It now says plainly
  that your timeline is untouched, so you never have to check for yourself.
  (`packages/ai-sdk`)

- **Chat history now belongs to the project where it was created.** Opening another
  project no longer shows conversations from unrelated work. New conversation records
  carry explicit project ownership, and the persistence boundary prevents cross-project
  list, load, save, or delete operations. Legacy unscoped records stay hidden rather
  than being exposed to an arbitrary project. (`apps/web-editor`, `apps/desktop`,
  `packages/shared-types`)

- **Editor side panels and preview controls now stay aligned when space is tight.**
  Source/Program playback controls remain centered below the picture; orientation,
  loop, grid, safe-area, zoom, and fullscreen controls sit at the right of the same
  Source/Program header. Transcript words wrap as readable phrases instead of four-word stair-steps,
  and the Assets header, filters, sort, and import actions restructure against the
  resizable rail without clipping. (`apps/web-editor`)

- **Captions break where a sentence breaks.** Captions were cut every N words, blind to
  what was being said, so lines ended on "the" or "and" and a caption could sit on screen
  through several seconds of silence. They now break at sentence ends first, then clauses,
  then pauses — never leaving an article or preposition stranded at the end of a line.
  Captions are also held long enough to read, split when speech arrives faster than the
  eye can follow, and no longer blink off and on between phrases. (`packages/editor-core`)

- **Asking the AI for captions and pressing Generate now give the same result.** The two
  paths had separate rules for cutting up speech and quietly disagreed on the same
  project. (`packages/ai-sdk`, `packages/editor-core`)

- **The caption list shows what the export will actually say.** For a word that straddled
  a caption boundary, the panel and the rendered video disagreed about which caption it
  belonged to. (`apps/web-editor`, `engine/python`)

- **Generate captions can be run twice.** Generating a second time now replaces the
  existing captions instead of colliding with them, so it is safe to re-run after
  re-transcribing or changing the cue length. (`apps/web-editor`)

- **Removed a caption checkbox that did nothing.** The Captions panel had a "Burn in on
  export" toggle that only changed a line of text next to it; caption burn-in is set in
  the Export dialog, which is where it always took effect. (`apps/web-editor`)

- **Importing media now shows what's happening.** Every file you import gets a shimmering
  placeholder card in the Assets panel while it's probed, copied, and analysed, then turns
  into the real thumbnail when it lands — so a large import no longer looks like nothing
  happened (the loading state was previously invisible). (`apps/web-editor`)

- **Header tooltips now open downward.** Tooltips on the buttons in the top bar pointed
  upward, off the top edge of the window; they now appear below their button.
  (`apps/web-editor`)

- **Stopping, switching chats, and closing the app now reliably end an AI run.** The
  assistant runs one agent at a time, and its lifecycle is now airtight end to end:
  clicking Stop always settles the run (no more chat stuck shimmering "in progress");
  opening a New chat or a past conversation while a run is live cleanly stops that run
  instead of orphaning it in the chat you left; and closing or reloading the app aborts
  the in-flight run. If the app is force-quit or crashes mid-run, the next launch closes
  out the interrupted run automatically, so you never reopen into a permanently stuck
  "in progress" state. (`apps/web-editor`, `apps/desktop`)

- **The message box no longer gets stuck on "Stop" after you leave and come back.** If an
  AI run finished while its sidebar was closed, reopening it left the composer frozen on
  the red Stop button so you couldn't send a new message. Run recovery now recognizes a
  run that completed while you were away and settles it immediately, restoring Send.
  (`apps/web-editor`)

- **Choosing a hosted transcription provider (Groq / NVIDIA) now works when the AI does
  the transcribing.** Selecting NVIDIA (or Groq) under Settings → AI → Speech-to-text
  only changed the manual **Transcribe** button — the in-app agent's `transcribe` always
  went to the local Whisper engine and failed with "ASR model is not installed" when no
  local model was set up. The provider choice is now saved with your AI settings, so the
  agent transcribes off-device with your hosted key just like the button does; local
  `whisper-cli` still runs in the engine as before. (`apps/desktop`, `apps/web-editor`,
  `packages/ai-sdk`, `packages/shared-types`)

- **Stopping an AI run no longer leaves a "Thinking…" shimmer or a scary red error.**
  When you hit Stop (or rejected a step) while the model was mid-thought, the last
  reasoning line kept shimmering forever and a "A terminal run cannot accept stream
  events." banner could appear. A stopped run now settles its in-flight thinking
  immediately and quietly ignores the stray tokens that arrive just after. (`packages/ai-sdk`,
  `apps/desktop`)

- **Transcription no longer completes with an empty `[]` transcript.** The old AI tool
  accepted caller-supplied words but never ran speech-to-text, so the model could submit
  `words: []` and erase the transcript. The Transcript panel now runs the selected local,
  Groq, or NVIDIA provider in the trusted desktop host, shows source/progress/error state,
  and applies only non-empty timed words through the reversible `set_transcript` patch.
  The in-app agent and MCP tool now request an asset only; ASR output is host-produced and
  schema-validated before apply. (`apps/desktop`, `apps/web-editor`,
  `packages/ai-sdk`, `packages/mcp-server`, `engine/python`)

- **Long AI runs no longer bury their work in one expanding checklist.** Each agent
  step now keeps its own short thinking record beside the tools it used, in the order
  the work happened. Regular runs stay a readable activity stream; turning on
  **Plan first** still shows the fixed plan you approved. (`packages/ai-sdk`,
  `apps/web-editor`)

- **Footage understanding no longer re-charges the TwelveLabs API for footage that
  hasn't changed, and no longer vanishes when you reopen a project.** The footage-map
  route required a live TwelveLabs index and a `ready` mapping *before* it would even
  look at its own on-disk cache, so a reopened project fell through to "This footage
  is not indexed yet" even though a perfectly good map was cached, and any hiccup in
  the live index meant paying Pegasus all over again. The content-hash cache is now
  authoritative and served **per footage, first** — an unchanged clip is a pure cache
  read (zero API calls), a reopened project keeps its map even if the live index is
  gone, and a project with several clips only fetches the *new* one while serving the
  rest from cache. Only the explicit **Rebuild** action re-reads Pegasus.
  (`engine/python/framepilot_engine/service.py`)

### Added

- **AI runs now have a durable recovery foundation.** The desktop can persist each
  orchestration run as a validated, append-only event log with atomic snapshots,
  idempotent event retries, monotonic sequencing, explicit schema migrations, and
  quarantine for corrupted state. A sender/project-scoped preload gateway now exposes
  typed start, approval, answer, steering, cancel, resume, patch-decision, snapshot,
  and replay-from-cursor operations without making renderer state authoritative.
  Desktop plan approvals, model questions, steering, and cancellation now use those
  durable commands and persisted wait gates; browser/dev keeps its in-process adapters.
  Existing streamed AI activity is written to the run log before it reaches the
  renderer, making that activity recoverable while the Effect Runtime migration proceeds.
  Reloading the editor reclaims an active run, replays missing activity from its
  acknowledged cursor, resumes live delivery, and keeps approval, answer, steering,
  and cancellation controls attached to the same durable run.
  (`apps/desktop/electron/ai/run-store.ts`, `run-coordinator.ts`, `run-ipc.ts`)

- **Agent host work now crosses one observable execution boundary.** Analysis and
  action tools requested by ordinary agent and question runs use the shared Effect
  Runtime for host dispatch, successful-result deduplication, cancellation, and durable
  effect recording while retaining the run's compute budget and existing tool-card
  behavior. Up-front agent plan drafting and the bounded repair completion use that
  boundary as well. Live agent turns now retain incremental text, reasoning, and tool
  calls through a streaming model effect whose complete lifecycle is recoverable.
  The non-streaming agent API follows the same path, and the duplicate orchestrator
  host cache/direct-executor fallback has been removed. (`packages/ai-sdk`,
  `apps/desktop`)

- **Approvals and agent questions are now real execution effects.** Waiting for a plan
  decision or an answer is visible to the same runtime lifecycle as model and host work,
  with stable identity, durable effect recording, cancellation propagation, and a
  bounded deadline instead of an opaque Promise inside an orchestration handler.
  (`packages/ai-sdk`, `apps/desktop`)

- **Desktop project saves now reject stale state.** Validated opens, saves, and external
  MCP-originated changes share a host-owned monotonic project revision and one serialized
  commit lane per project. Autosave sends its expected revision; if the file changed
  meanwhile, the editor shows a save error instead of overwriting newer work. AI run
  records now start with the real project revision rather than a hard-coded zero.
  (`apps/desktop`, `apps/web-editor`, `packages/shared-types`)

- **The desktop now has an authoritative patch commit command.** Patch requests are
  envelope-checked at IPC, validated and applied through editor-core against the current
  project, schema-validated again, and persisted inside the per-project revision lane.
  Stale but still valid edits rebase deterministically; overlapping or invalid edits are
  rejected without changing the project. AI review accepts, subset accepts, batch apply,
  and auto-apply now use this command and replace the workspace from its committed result
  instead of mutating renderer-only state. (`apps/desktop`, `apps/web-editor`,
  `packages/shared-types`)

- **Saved desktop AI runs no longer trust a renderer-supplied project document.** The
  request carries project identity and expected revision; Electron resolves the
  validated authoritative project and rejects stale runs before model or host work
  begins. Only an unsaved revision-zero project sends a one-time bootstrap document.
  (`apps/desktop`, `apps/web-editor`, `packages/shared-types`)

- **AI review decisions now reconcile with durable run truth.** A successful desktop
  patch commit records its patch id and committed project revision on the originating
  run, updates the terminal outcome to “completed with changes,” and preserves explicit
  rejections. Reloaded run history no longer says “no changes” after the user applied
  its edit. (`apps/desktop`, `apps/web-editor`, `packages/ai-sdk`)

- **Project revisions now survive app restarts.** Electron restores its atomic revision
  registry before opening the IPC command surface and advances the revision if the file
  changed while FramePilot was closed. AI conflicts are classified as cleanly
  rebaseable, overlapping/replan-required, or authority-required instead of collapsing
  every stale outcome into one generic failure. (`apps/desktop`, `packages/shared-types`)

- **Desktop auto-apply is now a durable execution policy.** The selected review or
  auto-commit policy is persisted with the run. In auto mode Electron commits each
  validated proposal before publishing it, records committed/stale/rebased truth,
  synchronizes the open workspace to the returned revision, and reports the correct
  terminal outcome. React no longer initiates desktop auto-commits.
  (`apps/desktop`, `apps/web-editor`, `packages/ai-sdk`)

- **One AI run is one deterministic Undo step.** Host commits persist project-scoped
  inverse history and collapse consecutive patches from the same durable run into one
  reversible entry. The renderer installs the authoritative committed project without
  applying the operations twice. (`packages/editor-core`, `apps/desktop`)

- **The Footage understanding panel now teaches as it reveals.** A dismissible deck of
  info cards explains, in plain editor language, what chapters and highlights are and
  how the map is read (once, cached, from the footage — not your current cut); it shows
  the first time and stays gone once dismissed, with a header **guide** toggle to bring
  it back. The content itself now animates in with a staggered spring reveal — the
  summary, each chapter, and each highlight rise into place in order — and the chapter
  under the playhead pulses so it's unmistakable while footage plays. All motion honors
  `prefers-reduced-motion`. (`apps/web-editor/src/components/FootageUnderstandingPanel.tsx`)

### Changed

- **Footage understanding is now about the footage, not the current edit.** The map
  is built from each asset's own source structure, so it's complete even when the clip
  is unplaced, trimmed to a sliver, or split — an empty timeline no longer means an
  empty understanding. When a clip *is* on the timeline you can still act on it: click
  a chapter to seek there, and the chapter under the playhead lights up as you play.
  Multi-clip projects group chapters by footage. (`engine/python/…/service.py`,
  `apps/web-editor/src/components/FootageUnderstandingPanel.tsx`,
  `apps/web-editor/src/editor/footageProjection.ts`)

- **The Footage understanding panel got a craft pass.** Chapters read as a vertical
  timeline spine; the map loads with a shimmer skeleton and honest, staged status copy
  for the slow first build ("Reading the footage…" → "Building the full map…"), holding
  the loader back so a cached open shows nothing at all; empty/offline states get a
  clear icon, a next step, and a retry; highlights are visually distinct; and the
  ambiguous lightbulb "rebuild" button is now a labeled **Rebuild** control — a normal
  open only reads the cache and never re-bills. (`apps/web-editor/src/components/FootageUnderstandingPanel.tsx`)

- **TwelveLabs understanding now runs on the official `twelvelabs` SDK.** The
  engine's TwelveLabs client (`brain/twelvelabs.py`) was a hand-rolled REST client,
  which is why silent API drift kept breaking it — a sunset `/summarize` endpoint,
  `/search` swapping `score` for `rank`, index `id` replacing `_id`. It is now a
  thin typed facade over the generated SDK, so the engine tracks the live v1.3 spec
  for free; the public methods, dataclasses, typed errors, and offline (`respx`)
  tests are unchanged, so no caller or behavior changed. (Note: the SDK currently
  ships without a declared license; it is vendored with that risk accepted and
  documented at the dependency and in ADR 0097.) `engine/python`

- **The AI sidebar no longer scolds a run that made no timeline edit.** Read and
  agent runs legitimately finish without an edit — describing footage, answering a
  question, planning — and the old "No changes were made — I couldn't turn this
  into an applicable timeline edit / try rephrasing" notice fired on every one of
  them, reading as a failure of a run that did its job. That gating is removed; the
  run's own output stands on its own. (`apps/web-editor/src/ai/runOutcome.ts`)

### Added

- **TwelveLabs transcript pull (engine).** On the TwelveLabs backend `/transcribe`
  now returns TwelveLabs' own word-level transcription for an indexed asset —
  fetched from `GET /indexes/{id}/videos/{id}?transcription=true`, which TwelveLabs
  produces when it indexes the audio — instead of running local whisper a second
  time over audio it already understood. A non-indexed asset still falls back to
  whisper. This is the foundation for making talking-head edits ("make it a 1-min
  video") work on TwelveLabs projects; the host wiring that applies the transcript
  to the project so the agent reads it is the next step.
  (`engine/python/framepilot_engine/brain/twelvelabs.py`, `service.py`)

### Fixed

- **The center stage no longer gets crushed to a sliver on a narrow window.**
  `WorkspaceShell`'s layout gave both side rails their full persisted pixel
  widths and let the program monitor/timeline absorb whatever was left, with no
  floor — so on a narrowed desktop window the rails stayed full width while the
  stage shrank toward zero. The rails now give way first: `WorkspaceShell`
  measures its own width and shrinks both rails (proportionally, never below
  their own minimums, collapsed rails untouched) to keep the stage at least
  320px. The Electron window also gained a `minWidth`/`minHeight` floor so the
  OS-level resize can't push the layout past the point the rails have room to
  give. (`packages/ui/src/WorkspaceShell/{useRailLayout,WorkspaceShell}.tsx`,
  `apps/desktop/electron/main.ts`)

- **The footage map works again on TwelveLabs projects.** Two TwelveLabs API
  changes had broken it. First, TwelveLabs sunset the `/summarize` and `/gist`
  endpoints (removed 2026-02-15) — a live index now answers HTTP 410
  `endpoint_deprecated` — so the Pegasus chapter/highlight/summary calls moved to
  the replacement `/analyze` endpoint with a JSON-schema `response_format`, parsing
  the same structured output. Second, `/analyze` (generate) requires a **Pegasus**
  model on the index, but FramePilot created indexes with Marengo only, so
  `/analyze` answered HTTP 400 `index_not_supported_for_generate`. New indexes now
  include `pegasus1.2` alongside Marengo, and a project whose index predates this
  (Marengo-only) now falls back to the built-in span/caption footage map instead of
  surfacing a raw HTTP 400 — re-indexing recreates the index with Pegasus and
  restores the richer Pegasus map. Neither change alters the cached map shape or any
  caller.
  (`engine/python/framepilot_engine/brain/twelvelabs.py`, `service.py`)

- **TwelveLabs visual search now ranks results instead of returning a flat wall
  of ties.** Marengo 3.0's search response carries each clip's `rank` (1 = best)
  and **no** numeric `score` field, but FramePilot only read `score` — so every
  clip arrived with `score = 0`. The agent then saw an undistinguished list of
  `rrf=0` scenes with no relevance signal, repeated the same search, and stopped
  with "no further edits could be found." Search now derives the score from the
  rank (`1/rank`, best-first) and queries the same **visual + audio +
  transcription** modalities the TwelveLabs dashboard uses, so FramePilot's top
  result matches the dashboard's. Index creation still uses only the valid
  `visual` + `audio` model options. (`engine/python/framepilot_engine/brain/twelvelabs.py`)
- **Visual search/description now reach the TwelveLabs backend on desktop.** When
  the TwelveLabs (or NVIDIA) key lived only in Settings — not the engine env —
  `search_visual` and `describe_footage` omitted it from their requests, so the
  engine fell back to the empty built-in `sqlite-vec` store and reported
  TwelveLabs-indexed footage as "not indexed yet" even though indexing had
  reached 100%. Both query routes now forward the host-held key (matching
  `index_media`): search reaches whichever backend indexed the footage, and
  `describe_footage` returns the honest "use visual search" message on TwelveLabs
  instead of a misleading empty result. Keys still never enter model context or
  logs. (`packages/ai-sdk/src/sidecar-executor.ts`)
- **TwelveLabs text search no longer fails with HTTP 400 `content_type_invalid`.**
  The client sent `/search` as `application/x-www-form-urlencoded`, which
  TwelveLabs rejects — its v1.3 Search API requires `multipart/form-data`. Text
  queries now post the fields as multipart parts (repeated `search_options` per
  modality preserved), matching the image-search path.
  (`engine/python/framepilot_engine/brain/twelvelabs.py`)
- **Analysis tools recover from a wrong `assetId` instead of dead-ending on a
  404.** When a tool call (`detect_scenes`, `analyze_silence`, …) passed an asset
  id that isn't in the project — e.g. the model appended a scene index to the real
  id — the engine returned a bare *"Asset 'X' not found in project."* The error now
  lists the project's real analysable asset ids (bounded), so the agent can
  self-correct on the next turn. (`engine/python/framepilot_engine/service.py`)

### Added

- **TwelveLabs as an optional media-understanding backend (ADR 0070).** When a
  **TwelveLabs API key** is set (Settings → AI → Embeddings, or the
  `TWELVELABS_API_KEY` env), FramePilot delegates video/image/audio understanding
  to TwelveLabs' hosted Marengo index — which understands a clip's visual, audio,
  and speech content together — instead of the built-in NVIDIA-embed + `sqlite-vec`
  pipeline. It slots in behind the **same `/brain/visual/*` routes**: index/search
  degrade honestly (`invalid_api_key`, `not_indexed`, or a clean fallback), map
  TwelveLabs clips onto the existing `EvidencePacket` contract (reported
  `backend: "twelvelabs"`), and change nothing when no key is set. Word-level
  captions/transcript stay on local whisper (no caption-timing regression);
  `describe_footage` is honestly unsupported on this backend (use visual search).
  The asset↔video mapping reuses existing brain tables — no schema migration; the
  key is host-owned, never logged. New: `engine/.../brain/twelvelabs.py` +
  `twelvelabs_index.py`, `TWELVELABS_API_KEY`, and a TwelveLabs key slot in the
  desktop config and web-editor Settings.
  (`engine/python/framepilot_engine/service.py`,
  `packages/ai-sdk/src/{visual-index-client,sidecar-executor}.ts`,
  `packages/shared-types/src/ipc.ts`, `apps/desktop/electron/ai/ai-config.ts`,
  `apps/web-editor/src/{editor/visualIndex.ts,components/SettingsDialog.tsx}`)
- **NVIDIA speech-to-text + a dedicated ASR API key (plan H0.1).** Settings → AI →
  Speech-to-text now offers **NVIDIA** (`nemotron-asr-streaming` on
  `integrate.api.nvidia.com`) alongside Local (whisper-cli) and Groq. Hosted ASR
  now authenticates with its **own pasteable API key**, stored in its own slot —
  no longer the chat provider's key — so a transcription account can differ from
  the chat account. The key is stored locally (desktop `ai-config.json` /
  browser localStorage), forwarded only to the chosen provider, and never to
  FramePilot. New `NvidiaTranscriptionProvider` mirrors the Groq ASR provider
  (OpenAI-compatible multipart `/audio/transcriptions`, word-level timestamps).
  Env: `FRAMEPILOT_ASR_API_KEY` (dedicated key), `FRAMEPILOT_ASR_NVIDIA_MODEL`
  (optional model override).
  (`packages/ai-sdk/src/providers/nvidia-asr.ts`,
  `apps/web-editor/src/components/SettingsDialog.tsx`,
  `apps/desktop/electron/ai/ai-config.ts`)
- **Template-based captions (schema v10, ADR 0069).** The caption system is now a
  45-template catalog (one-word, phrase, karaoke, build, boxed, editorial,
  aesthetic, cinematic families) replacing the previous 3 style presets end to
  end. The Captions panel gains a category-tabbed gallery whose tiles
  live-animate each template; picking one stamps `captionStyle.templateId` on
  generated caption clips (size/color/position layer as per-clip overrides).
  The program monitor previews the exact template behavior (active-word,
  cumulative build, karaoke fill, entrances, accent words) via a shared
  DOM interpreter, and the Python engine burns in the same catalog looks with
  bundled OFL fonts (Inter, Archivo Black, Oswald, DM Serif Display, Space
  Mono, Caveat, Nunito). Adding a template is pure catalog data — renderers
  interpret closed enum vocabularies, never template ids. The AI
  `set_caption_style` tool and the `add_captions` recipe select templates too.
  Old projects using the legacy `clean`/`bold-pop`/`subtle` presets migrate to
  their nearest templates (first data-transforming migration, v9 → v10);
  unstyled captions keep the byte-identical baseline render.

### Fixed

- **TwelveLabs indexing of long videos no longer stalls, and its status is
  traceable.** The whole-file upload to TwelveLabs now gets a generous timeout on
  both the engine (`POST /tasks`) and the index client, instead of sharing the
  120-second per-request bound that silently killed a large upload mid-stream and
  left the job stranded at 0%. The Indexing status panel now detects a
  TwelveLabs-backed project from its stored index — so it reports
  `backend: "twelvelabs"` (not `sqlite-vec`) even when the key lives only in
  Settings and the engine env is unset. Every TwelveLabs call (upload
  start/finish with file size + elapsed, each indexing poll, search result
  counts, and typed failures) is now logged for tracing — never the key or media
  bytes. (`engine/python/framepilot_engine/brain/{twelvelabs,twelvelabs_index}.py`,
  `engine/python/framepilot_engine/service.py`,
  `packages/ai-sdk/src/visual-index-client.ts`)

### Removed

- **The unsupported `extract_frames` and `commit_vision` protocol has been removed
  end to end.** The engine no longer exposes its frame-extraction or vision-commit
  routes; the AI SDK, MCP host, prompts, activity metadata, and run-budget accounting
  no longer advertise or route either tool. Visual grounding remains available through
  `search_visual`, `describe_footage`, and `index_media`.

### Changed
- **Visual indexing can now use a selected caption provider.** Settings → AI →
  Embeddings lets editors choose the configured vision-capable model that writes
  factual scene descriptions; desktop keeps that provider key out of the renderer.
  The coverage line now includes zero and nonzero caption totals whenever that
  provider is configured, and refreshes every two seconds while the Embeddings
  view remains open. The Settings content header was also removed to leave more
  room for controls.
- **Settings is now an editor control room instead of a flat preference list.**
  All six sections remain live, but are grouped into Workspace, Intelligence,
  and Reference with section context, task-based control cards, a persistent
  readiness rail, keyboard arrow/Home/End navigation, focus trapping/restoration,
  a side-by-side Editing/Playback layout on wide screens, and responsive
  horizontal navigation down to narrow windows. AI/provider,
  memory, shortcut, and local preference storage contracts are unchanged. See
  [the Settings guide](docs/guides/settings.md).
- **Visual search is now ~15–45× faster: `VisualVectorStore.search` p95 at 50k
  vectors dropped from ~1–3 s to ~64 ms, meeting the MI7.1 budget (< 100 ms).**
  The cost was never the vec0 KNN (~52 ms) but two per-search O(n) passes —
  rebuilding every `visual_spans` row into a Pydantic object and scanning the whole
  rowid→key map — run on each query. Both are now O(k) indexed point lookups for
  only the top-k hit rowids (k ≤ 50), so search time is essentially the raw KNN.
  Results, ordering, filters, and the empty-index / orphan-rowid / missing-metadata
  edge cases are byte-for-byte identical (all parity + edge tests green), with no
  schema, index, migration, or dependency change. The strict perf gate
  (`FRAMEPILOT_PERF=1`) now passes, and a new regression guard pins the O(k)
  property so a revert to full materialization fails a test.

### Fixed
- **Beat-synced agent runs no longer stop after repeatedly asking for the missing end
  of a beat grid.** Every detected onset—including non-uniform timestamps—is now passed
  to the model instead of truncating at 32 and approximating the rest from average BPM.
  If a turn still repeats only memoized reads, FramePilot gives it one bounded
  mutation/ask-only recovery turn, preventing another redundant read cycle. Plan
  checkmarks now require an applied validated edit rather than merely another model
  turn.
- **Beat-synced image edits no longer fail every `add_clip` with a duration
  mismatch.** The model now supplies one authoritative timeline span and the tool
  boundary derives the matching 1× source range in both the in-app orchestrator
  and Python/MCP mirror. Sub-second, non-uniform beat intervals therefore remain
  valid even when an image asset advertises a default five-second display range.
  Rejected zero-op runs also no longer display a misleading successful self-check.
- **Visual descriptions and agent-triggered indexing now return consistent,
  useful evidence.** `describe_footage` uses a dedicated local enumeration route
  instead of a neutral semantic top-k query, so it reads every indexed span in
  order without needing an embedding-key round trip. Agent `index_media` calls now
  receive the same host-resolved embedding and caption credentials as Settings,
  can backfill captions onto already-embedded footage, and reject provider status
  metadata such as `User Safety: safe` instead of storing it as scene content.
- **The model now receives complete structured visual evidence and bounded repair
  guidance.** Visual tool results preserve asset times, scenes, captions, dialogue,
  retriever sources, and RRF relevance (explicitly not confidence); failure recovery
  permits one corrected retry by failure class instead of open-ended repetition.
- **NVIDIA visual indexing no longer stops with HTTP 400 on a frame batch.**
  The embeddings endpoint requires `modality` to contain one entry for every
  item in `input`; FramePilot sent a one-item list for batches of up to eight.
  The request builder now produces equal-cardinality arrays for every batch,
  with a regression test that fails on the rejected broadcast-style payload.
- **Visual indexing silently indexed zero still images, every time, on
  ffmpeg 8.1 — jobs reported "done, 100%" while `visual_spans` stayed empty.**
  Root cause, confirmed by running the engine's exact ffmpeg command against a
  real project's photo on disk: ffmpeg 8.1's `image2` still-image demuxer
  returns **zero frames for any `-ss` value placed before `-i`, including
  `-ss 0`** — exit code 0, no error, just empty stdout. Every still-image
  extraction requests `t=0.0` (there is only one frame), and the frame/
  keyframe argv builders (`engine/python/framepilot_engine/visual_indexing.py`)
  unconditionally emitted `-ss <t>` before `-i` for every asset, image or
  video. A new `_seek_args()` helper omits the flag at `t <= 0` (verified
  equivalent for real video too — a seek-to-the-start is a no-op regardless of
  container), fixing frame/keyframe extraction for every still image.
- **"Index now" could crash the whole visual-indexing job (500, surfaced in
  the browser as a misleading CORS error) on the first asset ffmpeg couldn't
  decode a frame from, or the first non-retryable NVIDIA embeddings response**
  — and because a slice always resumes from the same unfinished cursor, one
  bad asset permanently blocked indexing every other asset in the project on
  every retry. `POST /brain/visual/index` only caught `KeyRingExhaustedError`;
  `FrameExtractionError` and `FFmpegError` (ffmpeg produced no frame, exited
  non-zero, timed out, or the binary was missing) or a `VisualEmbedError` (a
  non-retryable NVIDIA response) propagated out uncaught. Starlette's
  `CORSMiddleware` never wraps a response for an unhandled exception, so the
  crash showed up client-side as "blocked by CORS policy," hiding the real 500
  and its traceback. `FrameExtractionError`/`FFmpegError` are now caught
  per-asset in `_index_one_asset` (that one asset is reported `ok: false` with
  a reason; the rest of the slice still indexes), and `VisualEmbedError` is
  now caught at the route level like `KeyRingExhaustedError`, matching the
  honest-degrade convention the sibling `/brain/visual/search` route already
  used. Five regression tests reproduce each crash/silent-failure mode and
  confirm the fixed route returns 200 with an honest per-asset or per-slice
  result instead of a raw 500 or a false "done."
- **Settings → AI → Embeddings always reported "Analysis engine unreachable,"
  even with a healthy sidecar and a valid NVIDIA key.** `VisualIndexClient`
  stored the native `fetch` unbound and called it as `this.fetchFn(...)`; a
  browser's native `fetch` throws `Illegal invocation` when invoked with `this`
  rebound away from `window`, so every status/index/cancel request from this
  client failed before it ever reached the network — silently, since the
  degrade-to-`undefined` path swallows the error into a debug log. It's now
  bound to `globalThis` on construction, matching the ASR client's existing
  pattern, with a regression test that reproduces the real browser brand-check
  (not just a permissive `vi.fn()` stub) so this can't silently regress.
- Settings → AI → Embeddings also now re-probes the engine on window focus
  instead of only once on open, so a panel opened during sidecar startup
  self-recovers instead of staying stuck.

### Added
- **FramePilot can now see your footage — the AI edits from what's on screen,
  not just what was said.** Add an NVIDIA API key under Settings → AI →
  Embeddings and FramePilot builds a visual index of your media in the
  background: it samples frames, understands them, and writes a short
  description of every scene. Ask for "the product shot", "where the whiteboard
  appears", or "make a short from the demo part" and the AI now retrieves the
  matching moments with evidence — timecodes and captions it can cite — instead
  of guessing from the transcript. Nothing runs without a key (configuring one
  is your consent for frames to be sent to NVIDIA's cloud for indexing), and if
  a key isn't set, isn't indexed yet, or you're on the browser build, the AI
  says so honestly rather than inventing an answer. Give several comma-separated
  keys and it rotates between them automatically if one is rate-limited. See
  [the Media Intelligence guide](docs/guides/media-intelligence.md). (ADRs 0065,
  0066, 0067)
- **Documented performance budgets and non-flaky guards for visual search &
  indexing (MI7.1).** The visual retrieval path now has two published budgets —
  `VisualVectorStore.search` p95 < 100 ms at 50k vectors (sqlite-vec), and an
  index-write throughput floor — measured by `engine/python/tests/test_visual_perf.py`
  against a seeded synthetic corpus. The tight search assertion is opt-in behind
  `FRAMEPILOT_PERF=1` (the default suite measures + logs and asserts only a
  generous regression ceiling, so it never flakes on CI runners); the guard skips
  honestly when sqlite-vec cannot load. Measurement flagged a real gap (search p95
  at 50k was ~1–3 s — two per-search O(n) table materializations dominating, not the
  vec0 KNN), which the `performance-optimizer` follow-up above has since closed
  (~64 ms, strict gate green). See `docs/guides/performance-budgets.md`.

- **The desktop app now packages into a real, self-contained installer.**
  `pnpm desktop:dist` produces an app that runs on a machine with no Python,
  no `uv`, and no repo checkout: the web-editor UI is staged into the package
  (built with a relative base so it loads from `file://`), and the render
  engine ships as a frozen PyInstaller bundle under `Resources/engine/` that
  the app spawns as its sidecar (verified end-to-end: health check + a real
  validated render from the frozen binary). Dev builds keep running the engine
  from source via `uv`; `FRAMEPILOT_ENGINE_DIR` still overrides either mode.
  Known follow-ups: `ffprobe` is not yet bundled (media inspect on a clean
  machine needs it on PATH or `FRAMEPILOT_FFPROBE`), and notarized releases
  still need an afterSign hook to deep-sign the engine binaries. (ADR 0062)
- **Installers are now fully self-contained and release-ready.** A clean
  machine needs nothing preinstalled: `ffprobe` ships inside the app next to
  the engine (media import probing and render validation work out of the box —
  verified by rendering with an empty PATH), and the app automatically uses a
  bundled `whisper-cli` for transcription the moment one is shipped. Release
  builds deep-sign the engine for macOS notarization, and a new tag-triggered
  release pipeline builds signed installers for macOS (Apple Silicon + Intel),
  Windows, and Linux and stages them on a draft GitHub Release for review.
  (ADR 0063)
- **Transitions now play live in the preview.** Scrubbing or playing across a
  cut shows the same fade, cross-dissolve, push, zoom, blur, wipe, or slide
  ramp the export produces — on both the WebCodecs canvas engine and the DOM
  preview player — instead of only appearing after a render. The preview
  evaluates the exact envelope math the Python render engine uses (same
  constants, mirrored in `apps/web-editor/src/preview/transition-envelope.ts`,
  locked by unit tests on both sides). (ADR 0061)
- **Two new transition kinds: `wipe` and `slide`.** Wipe is a soft left→right
  reveal; slide enters the next shot from below (push's vertical cousin).
  Available from the transition picker, the `add_transition` AI tool, and the
  MCP server; no schema change or migration — kinds live in the op unions.
  (`packages/editor-core`, `engine/python/.../render/transitions.py`,
  ADR 0061)

### Changed
- **The web editor's chrome has a new, more polished dark look.** A near-black
  surface palette (replacing the previous mid-gray "cool neutral" ramp) and a
  blue accent throughout — the Export button, active rail icon, selected clip
  outline, snap toggle, and playhead. The top bar gained a theme toggle and a
  "Send feedback" link; the Preview transport gained a "Fit" zoom dropdown and
  a fullscreen button; the Assets panel header was simplified to a title +
  labelled Import button; the empty Inspector now shows an icon + "It's empty
  here" message instead of bare text; and the timeline toolbar's snap toggle
  and zoom controls moved into a new view-controls row (with a zoom slider and
  a "Main scene" label) directly above the ruler they affect, alongside a new
  Duplicate-clip toolbar button. Every existing keyboard shortcut, menu, and
  panel still works — this is a re-skin, not a feature change. Light theme's
  accent moved from orange to a matching blue for consistency.
  (`packages/ui/src/tokens.css`, `apps/web-editor/src/styles.css`,
  `Topbar.tsx`, `Editor.tsx`, `MediaBin.tsx`, `PreviewPlayer.tsx`,
  `Inspector.tsx`, `Toolbar.tsx`, `TimelineView.tsx`)
- **The AI's question route is now hard-scoped to read-only tools.** A Q&A
  turn's advertised tool surface is limited by construction to reading,
  analysis, and asking you — a mutating or rendering tool descriptor can never
  reach a question prompt (enforced by the new route scope and locked in by
  tests; the question route sent no tools before, so nothing changes today —
  this is the guaranteed ceiling for when it gains tool use).
  (`packages/ai-sdk/src/orchestrator.ts` — `agentTools(scope)`,
  `tool-scope.ts` — `QUESTION_ROUTE_PERMISSIONS`)
- **AI runs now stop honestly when they've converged.** A run whose last few
  turns each produced almost no new output and no edits now ends itself with a
  clear "converged" notice (with the token numbers that triggered it) instead
  of quietly burning through its budget on tiny look-around calls. This is
  distinct from the existing "stopped making progress" stall notice, and both
  thresholds are tunable per run. (`packages/ai-sdk/src/kernel/conductor.ts`,
  `orchestrator.ts`, `agent.ts`)
- **Long AI runs stay lean: old tool results are cleared, not carried.** When
  a run's action history grows past a size threshold, the bulky data payloads
  of older read/analysis results are replaced in place with
  `[old result cleared — re-read if needed]` — the AI keeps the full record of
  what it called and what succeeded, and a repeat read costs nothing thanks to
  the run's memo. Your own words (mid-run guidance, answers to the AI's
  questions) and the record of actual edits are never cleared.
  (`packages/ai-sdk/src/orchestrator.ts` — `clearNotePayloads`,
  `compactAgentLog`)
- **Cheaper long AI runs via prompt-cache-stable prefixes.** The AI assistant
  now assembles each turn's prompt as a byte-stable prefix (contract + plan +
  loaded skill playbooks, in a fixed order) followed by the parts that
  genuinely change each turn (new guidance you send mid-run, the action log),
  and advertises its tools in a deterministic sorted order — so providers'
  prompt caching keeps working across the turns of a run instead of silently
  missing. No behavior change; golden byte-stability tests lock it in.
  (`packages/ai-sdk/src/orchestrator.ts`, `tool-registry.ts`)
- **Faster AI turns on read-heavy steps.** When the AI assistant makes several
  read/analysis calls in one step (reading the timeline, the transcript, and
  detecting silences, say), those now run in parallel against the engine
  instead of one after another — roughly 3× faster on a three-read step —
  while edits themselves still apply strictly one at a time, in order, exactly
  as before. Tunable via `FRAMEPILOT_MAX_TOOL_CONCURRENCY` (default 4). See
  ADR 0060. (`packages/ai-sdk/src/concurrency.ts`, `orchestrator.ts`,
  `tool-registry.ts`)

### Added
- **Token-friendly AI reads for long-form projects.** Three new read tools —
  `get_timeline_summary` (compact per-track overview: counts, spans, flags),
  `get_clips` (windowed by track/time, paginated compact rows), and `get_clip`
  (one clip in full detail) — plus an optional `start`/`end` window on
  `get_transcript`, so the AI can orient on an hour-long project without
  dumping every clip and word into context. Mirrored in the Python registry
  (parity-tested) and exposed over MCP automatically.
- **Python patch engine reaches operation parity with TS.** The engine's
  `Operation` union, apply/invert, and patch validator now cover the layer ops
  (`add_layer`/`remove_layer`/`move_layer`), `set_effect_params`, and the
  v5–v8 styling ops (`set_caption_style`, `set_clip_speed`, `set_clip_crop`,
  `set_clip_blend_mode`) — previously TS-only, so Python-side validation
  rejected patches the app accepted. All are reversible (apply→invert
  round-trip tested), and the validator gained the TS speed/duration
  invariant check plus `duplicate_layer`/`invalid_speed` error codes.
- **Precise, id-addressed delete and track tools.** `delete_clip` /
  `delete_clips` remove specific clips by id (optionally rippling the gap
  closed), deriving the exact time range in-process so the model can no longer
  fat-finger a hand-computed `delete_range` and take out half a track;
  `remove_track` / `move_track` expose the existing reversible
  `remove_layer` / `move_layer` operations to the AI. Batch ripple deletes are
  applied back-to-front so every range stays valid.
- **Animated timeline feedback for AI edits, undo, and redo.** When an edit
  commits, the touched clips flare with a short glow (AI-authored edits get a
  stronger ember halo; undo reads cooler and quieter) and clips shifted by a
  ripple glide to their new position instead of snapping. Derived purely from
  the edit history (`useEditPulse`), rendered with `framer-motion` (new
  web-editor dependency, MIT, license-scanned), scoped so drags and playback
  stay animation-free, and honours `prefers-reduced-motion`. See
  `plan/AI-EDIT-CONTINUITY-AND-MOTION.md` Part B.

### Fixed
- **Agent runs no longer "start over" by wiping the timeline.** A run that
  found partially-edited state could clear a whole track with one
  `ripple_delete` and rebuild from scratch — destroying prior accepted work and
  looping forever across runs. Two-layer fix: the agent contract now states the
  given timeline is the user's progress and must be continued, and a
  deterministic wipe guard (`packages/ai-sdk/src/wipe-guard.ts`) rejects any
  delete that would clear every clip on a multi-clip track of pre-run work,
  with a corrective note steering the model to targeted edits. The guard stands
  down when the user's own prompt asks for removal/reset, and never blocks
  narrow silence-removal ripples, single-clip deletes, or the run reworking
  clips it created itself. See `plan/AI-EDIT-CONTINUITY-AND-MOTION.md` Part A.
  The guard now also judges a call's deletes **in aggregate** (several narrow
  deletes that together clear a track are the same wipe as one wide range) and
  covers `remove_layer` (removing a populated track of pre-run work is
  rejected the same way, now that `remove_track` is an AI tool).
- **`FRAMEPILOT_SOUL_ROOT=~/.framepilot` (and other path env vars) now work.**
  The engine parsed path env values with a bare `Path(raw)`, so a literal `~`
  from `.env` became a *relative* path under the sidecar's cwd — the
  cross-project soul silently wrote to `<engine cwd>/~/.framepilot` territory
  (i.e. nowhere useful) and the user's `~/.framepilot` stayed empty.
  `Settings.from_env` now `expanduser()`s `FRAMEPILOT_PROJECTS_ROOT`,
  `FRAMEPILOT_EMBEDDINGS_MODEL_DIR`, and `FRAMEPILOT_SOUL_ROOT`.

### Removed
- **The dedicated "beat montage" tool and planner fast-path are gone.** Product
  decision to simplify the AI tool surface and reduce maintenance burden: the
  `synthesize_beat_montage` tool (TS `packages/ai-sdk/src/kernel/montage.ts` /
  `montage-leaves.ts` and the mirrored Python
  `engine/python/framepilot_engine/analysis/montage.py`), its `select_shots`
  model step in `plan-driver.ts`, and its planner-only leaf registry
  (`PLANNER_LEAVES`, now folded into `RECIPE_LEAVES`) have been removed. The
  live kernel planner (`Orchestrator.streamPlannedEdit`) no longer has a
  hardcoded montage shape — it plans any edit, montage-shaped or not, through
  the general `propose_edit` step over the same proven recipe primitives.
  `detect_beats`/`detect_scenes` and `buildBeatGrid` are unaffected: the model
  can still detect beats/scenes and build a cut-on-the-beat edit itself, it
  just no longer has a one-shot "build me a montage" shortcut.

### Added
- **The AI can add its own tracks now.** When it needs to stack things that can't
  share a lane — a title over your b-roll, a picture-in-picture, an extra overlay,
  a second music bed — and no existing track has room, it creates a new one and
  places the clip there, instead of giving up or piling everything onto one track.
- **The AI can ask you a question instead of guessing.** When it hits something
  only you can settle — a request that could go two ways, a look that depends on
  taste, something it genuinely cannot tell from the file — it now asks, right in
  the sidebar, and waits. You pick an option or type whatever you actually meant,
  and it carries on from your answer. The questions are written by the AI for the
  situation in front of it, not picked from a list we wrote, so it can ask about
  things nobody thought of in advance. You can also dismiss a question, which
  stops the run rather than letting it assume.
- **"Cut this to the beat" now lands on the beat.** A new step reads the track's
  tempo and places every clip so each cut falls exactly on a beat — you choose the
  shots, the order, and how often to cut (every bar keeps its energy; every single
  beat is exhausting), and the timing is exact rather than approximate.

- **The AI remembers what you told it — memory tiers & session context (plan
  B6).** FramePilot already recorded which edits you accepted and rejected, but
  only as a terse internal note the AI never really read back. Now:
  - **Rejecting an edit teaches it something.** Each accepted/rejected edit is
    also written as prose to `memory/decisions.md` / `memory/corrections.md`
    beside your project, each entry naming the exact edit it refers to. Nothing
    is invented: FramePilot records *that* you rejected an edit, never a guess
    at why.
  - **A new `session_context` tool** (AI panel + MCP) lets the AI pull up what
    it already knows about a project — your media, the last session, what you
    turned down, what you kept — instead of starting cold every time. Hosts can
    also inject a bounded digest straight into the AI's context, where it leads
    with what you rejected (repeating one of those is the costliest mistake) and
    yields to your timeline when context is tight.
  - **Preferences that follow you between projects.** When the *same* correction
    shows up in two different projects, FramePilot promotes it to a
    cross-project profile in `~/.framepilot/soul/` — one project disliking
    something stays that project's business. You can also say "remember this
    across projects" explicitly.
  - **Memory that cannot grow forever.** Each file is capped and trims the
    oldest entries first, always keeping the newest, and says so in the file
    when it has trimmed.
  Everything here is derived and rebuildable — your `project.fp.json` stays the
  single source of truth — and it degrades honestly with no engine sidecar
  connected (the browser build simply has no memory tiers). See
  [docs/guides/project-brain.md](docs/guides/project-brain.md).
  (`engine/python/framepilot_engine/brain/memory.py`, `brain/soul.py`,
  `service.py`, `packages/ai-sdk/src/memory-client.ts`, `brain-client.ts`,
  `context-builder.ts`, `tool-registry.ts`)
- **A warmer, safer, more resilient AI engine room (plan B5).** Several
  under-the-hood improvements to how the AI runs analysis:
  - **The brain warms itself when you open a project.** Opening a project now
    kicks off a quiet background analysis pass over your media, so the first
    "find where I said X" or "remove the silences" is instant instead of
    waiting on a cold engine. It never blocks the app, cancels itself when you
    open another project, and re-opens are near-free (already-analysed clips
    are cached).
  - **Long analyses no longer risk a timeout.** Analysing a whole bin of clips
    is now paced in small chunks across turns (`POST /analyze/batch`) instead
    of one long call, and the work is journaled so a crash/restart shows
    exactly where it left off (`GET /brain/jobs`) rather than silently losing
    it.
  - **A safety budget on AI analysis.** Each AI run now has a per-run cap on
    frames extracted, ffmpeg time, and transcription minutes, so a runaway
    request hits an honest, bounded stop instead of the compute wall.
  - **A whole AI edit collapses into one review/undo step.** Every patch from a
    single AI run now shares a run id, so a host can offer "undo the whole run"
    as one step (the per-step review still works too).
  - **The AI recovers from a failed analysis tool instead of giving up.** When
    one analysis step fails but nothing downstream depends on it, the run now
    routes around it and finishes honestly instead of failing the whole thing.
  See [docs/guides/project-brain.md](docs/guides/project-brain.md).
  (`engine/python/framepilot_engine/service.py`, `brain/store.py`,
  `packages/ai-sdk/src/kernel/cost/analysis-caps.ts`, `session-warmup.ts`,
  `kernel/plan-driver.ts`, `apps/desktop/electron/main.ts`)
- **The AI can now SEE your footage — the vision protocol (plan B4).** New
  `extract_frames` and `commit_vision` tools (AI panel + MCP) let the driving
  model look at real frames: `extract_frames` pulls stills (one per detected
  shot, a uniform grid, or exact timestamps), the model looks at them, and
  `commit_vision` records what each shows (labels, a face count, a description).
  FramePilot ships **no built-in computer vision** — the seeing is deferred to
  the AI that is already driving the edit, and observations are stored in the
  project brain with model provenance (a later human edit is never silently
  overwritten). To place an observation on the timeline, the AI follows up with
  `add_marker`. This supersedes the never-built `detect_faces`. See
  [docs/adr/0096-model-vision-get-frame.md](docs/adr/0096-model-vision-get-frame.md).
  (`engine/python/framepilot_engine/analysis/frames.py`, `service.py`,
  `packages/ai-sdk/src/tool-registry.ts`, `sidecar-executor.ts`,
  `packages/mcp-server/src/analysis-client.ts`)
- **Ask the AI for moments "like this one" — semantic similarity search (plan
  B3).** A new `find_similar` tool (AI panel + MCP) ranks your project by
  *meaning*, not just words: "find shots similar to the hook", "other moments
  where I talk about pricing". It blends embedding-based cosine similarity with
  the keyword search from B2 (weighted 0.6 semantic / 0.4 keyword) and returns
  the same typed, timeline-anchored hits as `search_media`. Embeddings are
  **opt-in and no model is bundled** — install the `embeddings` extra and point
  `FRAMEPILOT_EMBEDDINGS_MODEL_DIR` at an ONNX text embedder to enable semantic
  ranking; without it, `find_similar` degrades honestly to keyword-only and the
  result says which ranking ran. Embeddings are rebuilt alongside the search
  index on every save (`POST /brain/similar`). See
  [docs/guides/project-brain.md](docs/guides/project-brain.md).
  (`engine/python/framepilot_engine/brain/embeddings.py`, `brain/similar.py`,
  `service.py`, `packages/ai-sdk/src/tool-registry.ts`, `sidecar-executor.ts`,
  `packages/mcp-server/src/analysis-client.ts`)
- **Ask the AI "find where I said X" — indexed search over your project (plan
  B2).** The project brain now keeps FTS5 full-text indexes over the
  transcript (per-utterance, same segmentation the AI's timeline index uses)
  and markers, rebuilt from the canonical document on every save
  (`POST /brain/index`) and on demand at query time. A new `search_media`
  tool (AI panel + MCP) returns ranked, typed hits — transcript moments with
  timeline times, markers by label, asset-name matches enriched with their
  clip placements — instead of the AI re-reading the whole transcript.
  Queries are reduced to quoted FTS terms so search syntax can never be
  injected; builds without FTS5 degrade honestly to asset-name matches. The
  semantic timeline index also gains `loudness`/`black` slices fed from the
  brain's persisted analysis rows. (`engine/python/framepilot_engine/brain/fts.py`,
  `service.py`, `packages/ai-sdk/src/tool-registry.ts`, `sidecar-executor.ts`,
  `packages/mcp-server/src/analysis-client.ts`,
  `packages/ai-sdk/src/kernel/semantic-index/semantic-index.ts`)
- **The AI remembers what it learns about your media (plan B1).** Analysis is
  now a persisted substrate, not a per-session scratchpad: loudness (EBU R128),
  black-frame, and freeze detection join silence/scenes/beats as first-class
  analyzers; one `POST /analyze` route runs depth-tiered passes
  (`quick`/`standard`/`deep`); and every result is cached in the project brain
  keyed by the source file's content hash — re-running is instant, re-exporting
  the source honestly invalidates. The AI loop reads it back: agent runs start
  with the semantic index warmed from previous runs' results
  (`createAnalysisBagWarmer` → `OrchestratorOptions.warmAnalysis`), repeat
  analysis calls are served "(from project brain)" without re-running ffmpeg,
  and each pass regenerates `memory/bin_summary.md` — a small readable digest of
  every asset's duration, resolution, loudness, scenes, silence %, and opening
  transcript words. Everything degrades honestly when there is no sidecar or
  brain. See [docs/guides/project-brain.md](docs/guides/project-brain.md).
- **Project Brain (engine substrate, plan B0).** The Python sidecar now keeps a
  per-project `brain.sqlite` under `.framepilot-derived/<projectId>/` — a derived,
  rebuildable cache of everything analysis learns about your media (probes,
  content hashes, and soon persisted silence/scene/loudness results and
  transcript search). Media imports record into it automatically on desktop;
  provenance rules guarantee a value you set by hand is never silently
  overwritten by a tool or a model. New sidecar routes: `GET /brain/status`,
  `POST /brain/rebuild` (re-derives the database from its per-asset
  `analysis.json` sidecars, byte-identically). Deleting the derived directory
  remains safe — the project file stays the only source of truth. See
  [ADR 0058](docs/adr/0058-project-brain-derived-sqlite-substrate.md).
- **`deepseek` provider — DeepSeek's `deepseek-chat` and `deepseek-reasoner`.** A new AI
  provider behind the shared OpenAI-compatible adapter, so it streams and tool-calls exactly
  like the other providers. Add a `DEEPSEEK_API_KEY` in Settings → AI (or the env) and pick a
  model (defaults to `deepseek-chat`); `deepseek-reasoner`'s chain-of-thought is surfaced
  separately from its answer, same as the other reasoning models. See
  [docs/guides/ai-providers.md](docs/guides/ai-providers.md#deepseek).
- **The AI agent now edits with the judgment of a senior editor, across the
  whole craft.** Fourteen new built-in playbooks cover the full professional
  workflow — prepping and logging footage, crafting hooks, cutting silence and
  filler without chop, caption design, color correction and grading, audio
  mixing, cut/transition grammar, vertical reframing, b-roll and layered
  compositing, beat-synced cutting, speed ramps, titles, long-form story
  structure, and a pre-export finishing pass. Ask for "make it cinematic" or
  "cut this to the music" and the agent follows the relevant playbook's
  professional taste rules instead of improvising.
- **The AI agent now comes with built-in editing playbooks ("skills") it
  consults before specialized work.** Ask for a punch-in or a tighter cut and
  the agent first loads an expert playbook — e.g. *keyframe-animation* (easing
  choices, subtle zoom ranges, timing moves to speech) or *short-form-pacing* —
  and follows it, instead of improvising. Skills are markdown files bundled
  with the SDK (`packages/ai-sdk/skills/`); only a one-line manifest sits in
  the agent's context and the full playbook loads on demand via the new
  `load_skill` tool, available identically in the desktop app, web editor, and
  MCP server. (ADR 0057)

### Changed
- **The AI panel reads like a feed, not a filing cabinet.** Each step is a
  compact row on a single thread, and — this is the part that matters — it now
  *shows what happened* instead of hiding it behind a box you had to open. Each row
  is a single status line; expanding it reveals the tool's actual output (the real
  result, not a repeat of the label), and the full details are still one click further.
- **"Plan first" moved out of the message bar into the AI panel header**, next to
  the apply-mode control, and your choice now sticks between sessions instead of
  resetting every time you reopen the app.

### Fixed
- **The AI no longer describes footage it cannot see.** It was being asked to
  look at your clips and report what was in them — but it never actually received
  the pictures, only their file paths. So it did the only thing it could: it made
  them up, and those invented descriptions were saved to the project and reused
  later. FramePilot now checks whether the AI model you have selected can really
  see images; if it cannot, it is not asked to, and it will ask you instead. If it
  can (Claude and Gemini can), nothing changes. **If you have been running the AI
  on your footage, anything it "saw" before this release was a guess.**
- **Still photos work with the AI again.** Asking it to look at a photo failed
  outright, so on a photo project it had nothing to work with at all.
- **A long AI request no longer gives up before it starts — or spins in circles.**
  Asking for something ambitious made it read the project, load its playbooks and
  study the music — exactly the right groundwork — and then stop, having decided it
  was going in circles, without making a single edit. The run no longer tries to
  guess the AI's intent or nag it into editing with escalating prompts (which never
  scaled and, worse, cut real runs off one turn too early). Instead it judges one
  plain fact: is the run still making progress? Reading something new, or attempting
  an edit, is progress; re-reading what it already has is not — and re-reading is now
  answered from memory ("you already have this") so it can't be mistaken for work.
  The run continues as long as it progresses and stops honestly the moment it stalls.
  It also can't promise a ten-step plan it only has room to half-finish.
- **Planning a full movie or documentary no longer runs out of room mid-plan.**
  The agent's turn/edit budget was sized for a single short-form ask ("trim this",
  "add captions") and cut long-form, many-scene plans off partway through — not
  because anything went wrong, just because it hit the ceiling. The budget is now
  sized for long-form work, and the run only stops on a genuine stall (repeatedly
  learning nothing new), which now takes noticeably longer to trigger.
### Changed
- **The AI now consults its editing playbooks automatically during agent runs.**
  The agent is instructed to load the matching expert playbook (pacing, hooks,
  captions, color, audio, reframing, transitions…) before specialized work and
  follow its professional taste rules, and its plans are ordered the way an
  editor works: structure first, then pacing, then polish. Under the hood every
  prompt the AI reads now lives in one audited module, so its editing voice
  stays consistent across chat, plan, edit, and agent modes.
- **Auto mode now applies each AI edit the moment it happens — no more waiting
  for the whole run to finish.** The agent proposes its edits step by step; with
  apply mode set to Auto, every validated step lands on your timeline instantly,
  and each step is its own Undo entry so you can peel back individual actions.
  In Manual mode you now review a stack of per-step edit cards (labeled
  "Step 1", "Step 2", …) with Accept/Reject per step plus Apply all — instead of
  one combined edit at the end. Anyone consuming the SDK event stream should
  note agent runs no longer emit a combined final diff; each applied turn emits
  its own `scope:'turn'` diff. (ADR 0056)

### Fixed
- **Agent mode no longer "reads the manual" forever and then changes nothing.**
  Ask for something ambitious — "re-edit this to a tighter beat sync" — and the
  AI would look up its editing playbooks over and over, narrate a confident
  ten-step plan, and finish with "No changes were made." It was not stalling or
  ignoring you: it only ever received about a third of each playbook, cut
  mid-sentence, so it kept asking for the rest until it ran out of turns. The AI
  now gets each playbook **in full**, and keeps it for the whole run instead of
  forgetting it a few steps later — so the turns it used to spend re-reading go
  into actually cutting your video. Long, multi-skill requests (beat sync +
  keyframes + colour + audio) are the ones that improve most.
- **Asking for frames "every N seconds" can no longer hang the analysis engine
  (plan B7).** Requesting a very fine spacing (say, every millisecond) made
  FramePilot plan every one of those moments before applying its own 16-frame
  limit — on a long clip that is billions of moments, and the engine would stop
  responding. It now spaces the frames out to fit the limit from the start. You
  could never have received more than 16 frames either way, so the only thing
  that changes is which moments get sampled.
  (`engine/python/framepilot_engine/analysis/frames.py`)
- **Derived project data stays out of version control.** `.framepilot-derived/`,
  `brain.sqlite`, and extracted frames (which are stills of your own footage) are
  now ignored explicitly rather than only incidentally — they were only covered
  while your projects lived in the default folder. (`.gitignore`)
- **You can now see what the AI is doing at a glance.** While a run is in flight
  the sidebar header shows a live shimmering status label ("Thinking…",
  "Running tool…", "Editing…") that tracks the agent's actual state — before,
  it was an unlabeled spinner, so a "thinking" agent looked stalled. The
  redundant little spinner next to the reasoning "Thinking…" text is gone too;
  the shimmer itself is the activity signal. (`AiSidebar`/`EventNode`)
- **The AI agent no longer claims edits it didn't make — and it fixes its own
  mistakes instead of giving up.** Previously a step could show a green checkmark
  ("Added text overlay…") and then the run would end with "No edits were applied —
  … Try rephrasing the request": edits were only checked at the end of a turn, and
  a rejected turn silently killed the run. Now every edit is validated the moment
  the agent proposes it — an impossible edit (say, two overlapping text layers on
  the same track) fails its own step with the actual reason, the valid edits still
  land, and the agent reads that reason and retries with a corrected edit instead
  of stopping. The agent is also now told up front that clips on one track can
  never overlap, so it stacks simultaneous overlays on separate tracks in the
  first place. (`packages/ai-sdk` orchestrator + conductor)
- **A failed AI step now offers Retry and Copy details right there, and its raw
  error text stays tucked away until you ask for it.** An error like "Render
  failed" used to just dump a technical detail block; it now shows a plain
  "Show details" toggle plus one-click **Retry** (the same retry the action bar
  already offered) when the step can be retried, and a **Copy details** button
  for sharing the exact error text. (`AiSidebar`/`EventNode`)
- **Reopening a chat now picks up exactly where you left it** — your unsent
  draft, which tool cards you had expanded, and your scroll position are
  restored instead of resetting to a blank conversation. (`AiSidebar`, using the
  already-persisted conversation UI state)
- **Screen readers no longer narrate scrolling as if it were new AI output.**
  The conversation list's live region used to announce every row that scrolled
  into view; now only genuinely new streamed replies are announced, and modals
  (tool details, the edit-preview popup) trap keyboard focus instead of letting
  Tab escape to the page behind them. (`AiSidebar`, `EventNode`, `DiffPreviewModal`)

### Changed
- **The AI copilot now understands what you actually asked.** In Agent mode, every
  request is read in full and routed intelligently instead of by keyword-matching. So
  "hi, add an intro using advanced keyframes and make it professional" now runs a real
  edit (the agent) instead of being mistaken for a canned action and replying "no changes
  were made." And a plain "hi" or a quick question gets a short, direct answer — no more
  spinning up a full plan for small talk. Commands you've saved as workflows still run
  instantly with zero AI cost. (`streamAuto` + the model command classifier; ADR 0055.)
- **The AI sidebar now narrates every step in editor language.** Newer actions that
  used to show data-model names ("Set clip blend mode", "Analyze silence") now read
  like an editor talking: "Finding silences in interview.mp4", "Reframing Intro.mp4",
  "Changed clip speed", "Styled captions", "Added marker". Analysis and styling steps
  name the clip or file they touch, and phrases never trail off when no clip is named.
  (`packages/ai-sdk/src/describe.ts`)

### Added
- **Project History panel — see and rewind every edit.** A new **History** button
  in the header (or ⌘⇧H) opens a right-side panel that lists every change you've
  made, end to end, as a scrubbable timeline. Each entry shows a plain-language
  label ("Trimmed clip", "Added captions") with the affected clip/track, whether
  **you** or the **AI** made it (and, for AI edits, the reason), and how long ago.
  Click any point to instantly jump the project back — or forward — to that state;
  the current point is marked and undone steps are shown dimmed so you always know
  where you are. Hovering an edit previews exactly what it changed (before → after).
  Undo, redo, and jump-to-start/latest live right in the panel, and **your history
  now survives closing and reopening the project.**
  (`apps/web-editor/src/components/HistoryPanel.tsx`,
  `packages/editor-core/src/history.ts`)

### Changed
- **New orange brand identity, everywhere.** FramePilot now uses its real logo
  mark (a filmstrip "F") and a warm orange accent in place of the placeholder
  violet-blue mark and indigo accent — the app icon, favicon, website, and
  editor all match. (`packages/ui/src/tokens.css`, `apps/website/src/app`,
  `apps/desktop/electron-builder.yml`)
- **Reorganized the timeline toolbar so every control has one clear home.**
  Tools (Selection/Blade), clip actions (Split/Delete/Ripple delete), Markers,
  Edit mode, and History are now grouped left-to-right by what they do, with
  Zoom out/in/**to fit** together on the right. The duplicate blade control and
  the duplicate Export button are gone — Add track now lives with the tracks
  (in the track-header gutter, with a Video/Audio choice), and a new **Snapping**
  toggle sits right in the toolbar instead of only in Settings. On a narrow
  window, the least-used groups tuck into a "⋯ More" menu instead of wrapping.
  (`apps/web-editor/src/components/Toolbar.tsx`,
  `apps/web-editor/src/components/TimelineView.tsx`)
- **Removed the "Timeline updated" pop-up after every edit.** With the new History
  panel keeping a permanent, reversible record of every change, the little toast
  that flashed after each edit was redundant — so it's gone. Error messages (for a
  change that couldn't be applied) still appear. (`apps/web-editor/src/components/Toasts.tsx`)
- **Redesigned header: a renameable project title and a labelled save status,
  replacing the ambiguous status dot.** Click the project name (or press F2) to
  rename it inline — Enter commits, Esc cancels. Next to it, a small dot-plus-word
  indicator now always says what's happening in plain language (**Saved**,
  **Unsaved**, **Saving…**, or **Couldn't save**, with the reason on hover) instead
  of a bare colored dot whose meaning had to be guessed. The transient "Saved to
  ~/…" text that used to briefly cover the project name after every Save/Open is
  gone — that feedback now lives entirely in the status indicator.
  (`apps/web-editor/src/components/Topbar.tsx`, `apps/web-editor/src/App.tsx`)
- **Timeline tooltips now explain what a control actually does, not just its
  name.** Hovering the razor, zoom, add-layer, track mute/hide/lock/solo
  controls, and every toolbar action (split, delete, ripple delete, marker,
  undo/redo, export) now shows a short plain-language line under the term —
  e.g. "Ripple delete" now also says it shifts later clips back to close the
  gap, and "Solo track" explains it's preview-only and doesn't touch your
  export. (`apps/web-editor/src/components/Tooltip.tsx`,
  `apps/web-editor/src/components/TimelineView.tsx`,
  `apps/web-editor/src/components/Toolbar.tsx`)

### Fixed
- **Still photos (JPEG/PNG/WebP) now show their picture again — in the media
  bin, the Source preview, and on the timeline.** ffprobe reports a photo as a
  single-frame video stream with a bogus ~0.04-second duration, and the import
  classifier keyed off that duration — so every imported photo was mislabelled a
  zero-length *video*. The timeline then chased per-frame filmstrip thumbnails
  (and a preview proxy) that are never generated for a still image, producing a
  flood of `fp-media request denied: ENOENT … /thumbs/thumb_000.png`, blank
  preview frames, and play-icon placeholders instead of the photo. The engine
  now classifies images on the container format, not duration
  (`MediaInfo.is_image`), so a photo imports as `image` with its own file as its
  thumbnail and no proxy. The editor is also hardened so an already-imported
  project renders correctly without re-importing: an image always previews from
  its own source (never a proxy), uses its own source as its bin thumbnail
  (ignoring any stale derived `thumb_*.png` pointer left by an older import), and
  is drawn as one tiled still on the timeline rather than a per-frame filmstrip.
  A photo's bin tile also no longer shows a play-triangle overlay or a `0:05`
  duration badge — a still is not playable and has no intrinsic duration (the
  `5s` is just the default length it takes when placed on the timeline).
  (`engine/python/framepilot_engine/media/probe.py`,
  `engine/python/framepilot_engine/service.py`,
  `apps/web-editor/src/editor/media.ts`,
  `apps/web-editor/src/editor/useAssetThumbnail.ts`,
  `apps/web-editor/src/editor/selectors.ts`)

### Changed
- **`POST /render` (final export) is now asynchronous, end to end (plan
  H1.3a+H1.3b, ADR 0050).** The route used to block the HTTP request until
  FFmpeg finished and return `200` with the completed (or failed) `RenderJob`.
  It now submits to the already-tested `RenderQueue`
  (`engine/python/framepilot_engine/render/queue.py`) and returns `202`
  immediately with `{ "jobId": "...", "status": "queued" }`. Poll
  `GET /render/jobs/{job_id}` for progress/result, or cancel with
  `POST /render/jobs/{job_id}/cancel` (idempotent no-op on an already-terminal
  job; `404` if unknown). This unblocks real mid-encode cancellation — a hung
  FFmpeg encode can now actually be killed instead of tying up the sidecar's
  only render slot. `POST /render/preview` is unchanged and still synchronous
  on purpose: previews are downscaled and short, and callers want an
  immediate result, not a job to poll. The export dialog now speaks this
  contract directly: exporting shows real **Queued → Rendering** status (no
  fabricated progress bar — the engine doesn't report a live percentage, only
  the coarse status) and a working **Cancel export** button.

### Fixed
- **Editing no longer freezes the experimental WebCodecs preview.** Every cut,
  trim, or delete used to reload and re-decode all of the timeline's media
  behind the scenes — a multi-second hang after each edit on real projects in
  the desktop app. The preview now keeps everything it already loaded and only
  reads media that is new to the timeline, so edits land instantly and
  playback picks right back up.
- **The experimental WebCodecs preview no longer lags on real camera footage.**
  Playing a timeline cut from original (unproxied) files — long-GOP, B-frame,
  high-resolution clips straight off a phone or camera — used to stutter and
  buffer, and clips could even show slightly wrong frames. The preview's
  decoder now streams ahead of the playhead instead of restarting for every
  few frames, and maps every frame by its exact timestamp, so rapid cuts,
  still images, a music track, and heavy scrubbing all play smoothly against
  real footage.

### Added
- **Timeline: duplicate clips and roll edits with Cmd/Ctrl-drag, plus audio fade
  handles.** Hold Cmd (Ctrl on Windows) while dragging a clip to drop a copy at
  the new spot instead of moving the original — the source clip never moves.
  Hold Cmd/Ctrl while dragging a trim handle on a cut where two clips touch to
  **roll the edit**: both clips' edges move together in one step, so the total
  length of the pair never changes. Audio clips now show small corner handles
  for fade-in/fade-out — drag them right on the timeline instead of opening the
  Inspector's Audio panel. (Alt is unchanged: it still inverts snapping while
  you drag.) (`apps/web-editor/src/components/TimelineView.tsx`,
  `apps/web-editor/src/editor/patch-builders.ts`)
- **New `lead-prompt-engineer` subagent** (`.agents/agents/claude/lead-prompt-engineer.md`,
  codex TOML + opencode entry, referenced from `CLAUDE.md` §8). Owns every string
  the model reads and every model-authored string the user sees — the system
  contract and context-builder prompt blocks (`packages/ai-sdk/src/context-builder.ts`),
  tool names/descriptions (TS registry + Python mirror + MCP parity), orchestrator
  mode instructions, and the model-layer copy streamed to the editor UI. WHY: prompt
  text was edited ad hoc across four surfaces with no owner enforcing the
  model/UI/customer audience split, determinism, or token/cache discipline; harness
  prompt patterns (Claude Code, Codex) are now applied for an audience of video
  editors rather than programmers. `CLAUDE.md` §8 also now lists the existing
  `performance-monitor`/`performance-optimizer` subagents it had missed.
- **A bigger, clearer AI edit-review popup.** The Review-changes popup is now a
  large comparison surface with **one shared playhead** — a single draggable
  scrubber (with jump-to-change buttons and change markers) that drives the
  before and after side by side at the same instant, instead of two separate
  transports. It uses a clear two-button **Keep / Remove** control per change (a
  check and a cross, instead of one toggle whose tooltip contradicted its icon),
  and its compare controls read in plain language ("Overlay", "Peek original",
  "Side by side") with tooltips that explain each. Clicking a clip, caption, or
  image chip in a suggested edit opens a read-only **before / after** preview for
  just that change. In the sidebar, a proposal's **Accept / Reject** now sit in a compact
  footer attached to the card (with **Show preview** and **Jump to timeline**),
  batch **Apply all / Reject all** move to the right, the context bar shows real
  rounded badges, and the composer gets a rounded send button — smaller, tighter,
  less busy.
- **Review an AI edit change-by-change before it touches your timeline.** The AI
  sidebar's **Show preview** now opens a **Review changes** popup: every change in
  the suggested edit is listed in plain language with the moment it happens
  (0:04, 0:08…), and you can **keep some and remove others** with a click. The
  before/after player shows exactly the changes you kept — and starts playing
  right where the edit lands, not back at 0:00 — so you see the difference
  instantly. Apply only what you kept and it commits as one clean edit you can
  Undo; **Jump to timeline** drops your playhead on the change. If a change you
  kept depends on one you removed, the popup tells you honestly instead of
  half-applying anything.
- **A calmer, editor-first AI sidebar.** The assistant now reads like a video
  editor's tool, not a developer console: no raw code, ids, or millisecond
  timings — steps read "instant" or "2s", the details view explains what
  happened in words (which clips, tracks, and files it touched), and edit cards
  speak plainly ("Suggested edit", "Can't apply this edit"). The conversation
  auto-scrolls as replies stream in but stays put the moment you scroll up to
  read something, and the "thinking" panel tidies itself away once the assistant
  is done.
- **Smoother multi-clip preview via an experimental WebCodecs compositor.** Turn
  on **Settings → Playback → WebCodecs preview (experimental)** to play a
  multi-clip montage as one continuous, frame-exact decode on a single canvas —
  no swap hitch at cuts — with transform, crop, color grade, blend mode, and
  text/caption overlays composited live and 9:16 (or any aspect) projects
  letterboxed like the export. If your media or GPU can't support it, the editor
  quietly falls back to the normal preview, so the switch is always safe to try.
  Off by default while it's polished; the deterministic export is unchanged.
- **Pin extra clips/assets as AI context with "@" (H1.5c).** Type `@` in the AI
  sidebar's composer to search your timeline clips and media-bin assets, and
  pick one to pin as extra context for your request — separate from (and in
  addition to) the "Selected" chip you already get from a live timeline
  selection. Each pin shows as its own removable chip, and you can pin as many
  as you like. Not included in this slice: pinning a raw time range, a marker,
  or a whole track by name — only individual clips and assets, for now.
- **A Source monitor, separate from the Program monitor (H1.7, J3 —
  source-vs-program split).** The center stage now has **Source | Program**
  tabs. Clicking an asset in the Media panel (not double-clicking — that still
  adds it straight to the timeline, unchanged) loads it into the new, read-only
  Source monitor and switches to it: its own transport (play/pause/frame-step/
  scrub), independent of the project timeline. You can mark an **in/out range**
  on the loaded clip (`I`/`O`, or the In/Out buttons) to preview a sub-range
  before deciding what to do with it — shown as a highlighted band on the
  scrubber. This is local, throwaway preview state: it never creates a clip,
  marker, or any project mutation, and switching back to Program leaves your
  edit exactly as it was. **Not included in this slice** (deferred, not
  dropped): inserting/overwriting the marked range onto the timeline,
  three-point editing, and gang/sync playback between the two monitors.
  (`apps/web-editor/src/components/SourceMonitor.tsx` (new),
  `components/Editor.tsx`, `components/MediaBin.tsx`.)
- **The program monitor now has a safe-area guides toggle (H1.7, J3).** A new
  button next to the existing rule-of-thirds grid toggle overlays broadcast-
  style action-safe (90% of frame) and title-safe (80% of frame) guide rects —
  pure CSS on the existing `.preview-frame`, so it works unchanged for both
  9:16 and 16:9 projects. Off by default, same persisted-preference pattern as
  the grid (`safeAreaGuidesByDefault` in Settings → Playback); also toggleable
  from the monitor toolbar. (`apps/web-editor/src/editor/useSettings.tsx`,
  `components/PreviewPlayer.tsx`, `components/SettingsDialog.tsx`,
  `styles.css`.)
- **AI review now offers side-by-side compare, next to the existing hold-to-
  compare toggle (H1.5, J3).** When reviewing a proposed AI edit, a new
  layout switch — "Hold to compare" / "Side by side" — lets you play or
  scrub before and after at the same time, in two panels, instead of holding
  a button to flip between them. Both panels always show the same instant;
  only the after (edited) panel plays audio, so you don't hear both at once.
  The existing hold-to-compare toggle is unchanged and still the default.
  Wipe compare (a single frame with a draggable before/after split line) is
  a natural next step planned as a follow-up, not included here.
  (`apps/web-editor/src/components/AiReviewPlayer.tsx`,
  `components/PreviewPlayer.tsx`, `components/PreviewAudioMixer.tsx`,
  `styles.css`.)
- **A large Agent-mode plan now pauses for your approval before it touches
  anything (P11.3 — plan-approval gate).** With **Plan first** on (the
  default), the assistant already drafts a numbered plan before it starts
  editing. Now, if that plan has more than 3 steps, the run stops right
  there and shows you the full plan with three choices: **Approve** (runs it
  exactly as drafted), **Edit request** (cancels the run — nothing was
  touched — and puts your original prompt back in the composer so you can
  refine it before trying again), or **Cancel** (stops outright, nothing
  touched). Small plans — the common "trim this," "add captions" asks —
  are never gated; only a plan bigger than the everyday case pauses for a
  look before it runs. Browser only for now: the desktop app's AI runs
  travel over IPC, which can't yet carry a live approve/cancel decision
  back to a paused run, so desktop keeps running plans of any size
  un-gated until that wiring lands. (`packages/ai-sdk/src/run-controls.ts`,
  `src/kernel/conductor.ts` — `PLAN_APPROVAL_STEP_THRESHOLD`,
  `src/orchestrator.ts`; `apps/web-editor/src/components/ai/
  PlanApprovalCard.tsx`, `components/ai/AiSidebar.tsx`. See
  `plan/AGENT-NATIVE-COMPLETION-PLAN.md` P11.3/P12.4.)

- **You can now redirect a running Agent-mode task without stopping it
  (P11.4 — mid-run steering).** While the agent is working, a small input
  next to the running task lets you type extra guidance and send it —
  separate from the Stop button, and without waiting for the run to
  finish. Your message shows as "queued" until the agent reaches its next
  natural checkpoint (the same point where it already checks for Stop),
  at which point it folds your note into that step as an explicit
  instruction and confirms it in the conversation ("Steering applied:
  ..."). This is a next-checkpoint nudge, not an instant mid-step
  redirect — if you send a message while the agent is mid-tool-call, it
  waits for that call to finish before applying, then applies before the
  next step starts. Browser only for now, same IPC limitation as the
  plan-approval gate above. (`packages/ai-sdk/src/run-controls.ts`,
  `src/orchestrator.ts`; `apps/web-editor/src/components/ai/
  SteeringInput.tsx`, `components/ai/AiSidebar.tsx`. See
  `plan/AGENT-NATIVE-COMPLETION-PLAN.md` P11.4/P12.5.)

- **Edit mode can now propose two alternative takes on the same request, and
  you pick one (H1.5 — variations / A-B compare).** A new "Show 2
  alternatives" toggle (Edit mode only, **off by default**) runs your request
  twice — two independent, real AI calls — and the review card gains a
  Take A / Take B switcher that re-points the same before/after preview at
  whichever candidate you're looking at. Accepting one discards the other; the
  card says so plainly, never leaving an orphaned pending take. Because a
  second take is a second real model call, this is opt-in and the usage chip
  shown after the run reflects the REAL combined cost of both calls, not just
  one — never hidden. Deterministic recipes (remove silences, add captions,
  fix pacing, punch in, …) never show this toggle: they produce the exact
  same result every time, so "variations" of one would just be the identical
  edit run twice — the toggle only appears for genuinely model-proposed edits.
  (`packages/ai-sdk/src/orchestrator.ts` — `editVariations`/
  `streamEditVariations`; `packages/ai-sdk/src/events.ts` — `DiffEvent.variants`;
  `apps/web-editor/src/components/ai/AiSidebar.tsx`,
  `components/ai/EventNode.tsx`. Browser only for this slice — see
  `plan/AGENT-NATIVE-COMPLETION-PLAN.md` P13.1.)

- **The AI sidebar now uses your timeline selection as context, and understands
  more of an editor's language (H1.5c).** Selecting clips before asking for an
  edit ("tighten this", "make it punchier") now actually scopes the request —
  the composer shows a removable "Selected: N clips, S–Es" chip, and the
  selection is threaded into the AI's context so a large-project request can
  stay focused on the part you're looking at. Removing the chip means that
  turn's request skips it (your removal is respected, not silently undone).
  The deterministic recipe router also now recognizes a first slice of
  creative phrasing with zero AI calls — "make it punchier", "tighten this
  up", "snappier", "build energy" all route straight to the pacing recipe.
  Phrases that don't honestly match an existing recipe ("let it breathe",
  "cut to the reaction", "match the music") still fall through to full
  planning rather than being forced onto the wrong edit. **Not included yet**
  (separate follow-up): an "@" picker to pin specific clips/assets/ranges as
  context beyond the current selection. (`apps/web-editor/src/editor/
  selectors.ts`, `components/ai/AiSidebar.tsx`, `components/ai/Composer.tsx`,
  `ai/composerActions.ts`; `packages/ai-sdk/src/kernel/router.ts`.)

- **`⌘K` / `Ctrl+K` opens a quick command palette, and a clip's right-click
  menu can ask the AI about it directly (H1.5c second half).** With a clip
  selected, `⌘K` opens a palette whose free-text box sends your prompt as an
  edit request scoped to that selection — same request path the AI sidebar's
  composer already uses. Right-clicking a clip now also offers "Ask AI about
  this clip," which selects it and opens the same scoped palette (the
  click-a-moment-and-describe-it loop). With nothing selected, the palette
  says so plainly and offers to open the full AI sidebar instead of silently
  doing nothing. After a quick edit lands, the AI sidebar stays open on the
  same conversation so you can keep refining. **Not included yet**: scoping
  to a raw point in the timeline/preview player (rather than a whole clip).
  (`apps/web-editor/src/components/CommandPalette.tsx` (new),
  `components/ClipContextMenu.tsx`, `components/ai/AiSidebar.tsx`,
  `editor/shortcuts.ts`.)

- **The AI's parallel "planner" path now handles more requests, is honest when
  it can't, and self-checks with the same rigor as every other path
  (H1.6 — kernel half, AGENT-NATIVE P11.1/P11.2/P11.5/P11.6).** Previously the
  live planner path recognized exactly one plan shape (the beat-sync montage)
  before falling back to the standard agent loop; it now recognizes any plan
  built from that shape's primitives **plus** every deterministic recipe's
  proven building blocks (silence/caption/pacing/hook/punch-in/filler-cleanup
  synthesis), so more novel requests can run through it instead of quietly
  falling back. When it genuinely can't handle a request, that decision now
  carries a specific, inspectable reason internally (unparseable plan,
  unsupported task shape, etc.) rather than one generic notice — a step
  toward the fallback being explainable, not just silent (the reason isn't
  surfaced in the UI yet — that's a follow-up). Separately, recipes and the
  planner path now run the SAME real technical self-check every AI edit
  already ran on the sequential agent path (duration target, caption
  alignment, safe area, missing assets, export settings) before a patch is
  offered for review — not just "did the patch apply," but "does it actually
  hold up." This is a trust/consistency fix, not a new visible feature: no UI
  changed. (`packages/ai-sdk/src/kernel/montage-leaves.ts` — `PLANNER_LEAVES`;
  `src/orchestrator.ts` — `isRecognizedPlan`, `PlannerFallbackReason`;
  `src/kernel/plan-driver.ts`; `src/kernel/recipe-leaves.ts` — `verify`;
  `src/events.ts` — `NotificationEvent.reason`/`.detail`. Plan-approval UI for
  large autonomous edits and mid-run steering are separate, still-pending
  follow-ups — see `plan/AGENT-NATIVE-COMPLETION-PLAN.md` P11.3/P11.4.)

- **Search your footage by what's said, not just by filename (H1.5/J4 —
  footage search v1).** The Media panel's search box now matches two things at
  once: asset names (partial/typo-tolerant, as before) and every word in your
  transcript. Type a word or phrase and see each spoken match with a few words
  of context and a timestamp; click a result to jump the playhead straight
  there, same as clicking a word in the Transcript panel. Matching is
  whole-word (so searching "cat" won't surface every "category"), and
  multi-word phrases ("thank you") match a run of consecutive words. Haven't
  transcribed yet? The panel says so plainly instead of showing a confusing
  empty list. (`apps/web-editor/src/editor/transcriptSearch.ts`,
  `MediaBin.tsx`.)

- **The Export dialog can now shape and even out your audio, not just clean it
  up.** Two new master-bus audio options join the existing Loudness/
  "Reduce background noise"/"Apply brick-wall limiter" controls: an **EQ
  preset** (Flat, Warm, Bright, or Voice clarity — each a sensible tone recipe
  for talking-head video) and an **"Even out volume" (voice compression)**
  checkbox that smooths out loud/quiet moments so your voice sits at a more
  consistent level. Both are optional, off by default, and combine with the
  existing audio options; no raw dials to fiddle with. (Engine: `RenderOptions.
  eq`/`.compression`, applied in the order de-noise → EQ → compression →
  loudness → limiter — see `plan/PLAN.md`'s H1.4 entry for the reasoning.)

- **Export presets are now named platforms — Reels, TikTok, Shorts, YouTube
  (plus Square) — each with a recommended loudness target.** The export
  dialog's preset picker used to list generic aspect-ratio names
  (`reels_9_16`, `square_1_1`, `linkedin_16_9`). It now lists the platforms
  creators actually target; picking one still sets the same resolution/aspect
  as before (Reels/TikTok/Shorts share 9:16 1080×1920; YouTube is 16:9
  1920×1080 — the same file that used to say "LinkedIn / YouTube" still
  exports fine for LinkedIn). Each preset also carries a recommended loudness
  default (-14 LUFS, the common streaming-platform convention) — the
  Loudness dropdown remains fully separate and user-overridable, this is just
  a sensible starting point per platform.

- **Clip speed, crop, and blend mode are now editable from the Inspector
  (plan H1.2, closing the last "no editor UI yet" gap on all three).** These
  three engine capabilities already rendered for real; they just had no way to
  set them. Now, with a clip selected: a **Speed** section sets a constant
  playback rate (presets 0.5x–4x, or a custom value); a **Crop** section sets
  a crop rect via x/y/width/height fields (numeric today — an on-canvas
  drag-to-crop is a tracked follow-up); and a **Blend mode** section picks
  from the engine's twelve compositing modes. Every change is one undoable
  edit, same as every other Inspector control. The live preview approximates
  crop and blend mode with native CSS (a rough "which region survives" mask
  for crop, `mix-blend-mode` for blend) — close, not pixel-exact; the
  deterministic result is always the real render. **Not yet included:**
  speed does not visually preview in the live monitor (the export/render is
  correct; only the on-screen scrub preview doesn't speed up yet) — a
  follow-up, tracked in `plan/PLAN.md` H1.2i.
- **Markers/chapters now persist end-to-end (schema v9, plan H1.2, C21 —
  follow-up to the schema-only slice below).** Pressing "M" at the playhead (or
  the toolbar's marker button) now builds a real, validated, undoable
  `add_marker`/`remove_marker` patch — through the same validate→apply→record
  pipeline as every other edit — instead of only touching local, non-persisted
  component state. `EditorState.markers`/`Project.markers` are now the same
  array; opening a project loads its markers, and Save/AI/undo/redo all see
  them. The timeline still shows a tick per marker, now reading real data and
  showing a labeled marker's ("chapter's") title as a tooltip. The Python
  engine's `Project` model gained a matching `markers: list[Marker]` field
  (schema parity restored, `SCHEMA_VERSION` 8→9 confirmed on the Python side).
  **Deferred, documented (not silent):** a click-to-rename affordance for
  promoting a marker to a titled chapter, and AI auto-chapter-generation from
  the transcript — both separate follow-ups; today's slice is add/remove +
  display, not a chapter-management UI.
- **Projects can now carry markers/chapters — schema + patch-engine capability
  only, no editor UI or AI tool yet (schema v9, plan H1.2).** The project
  schema's `Project.markers` is a new array of `{ id, time, label?, color? }`
  points on the timeline; a bare marker (no label) and a named "chapter" are
  the same shape (see ADR 0049 for why). New reversible `add_marker`/
  `remove_marker` project-scoped operations let one add/remove act as one
  undoable step (rather than replacing the whole marker list). **This is a
  foundation-layer capability only** — nothing is user-reachable yet; the
  existing preview-only marker ticks in the editor (`toggleMarker`) still
  don't persist, and the Python renderer/AI tool wiring are separate
  follow-ups (see `plan/PLAN.md` H1.2, ADR 0049).
- **Clips can now carry a compositing blend mode (multiply, screen, overlay,
  darken, lighten, and more) — schema + patch-engine capability only, no
  editor UI or render support yet (schema v8, plan H1.2).** The project
  schema's `Clip.blendMode` is an optional enum of twelve standard blend modes
  (chosen as the subset Pillow/NumPy per-channel arithmetic can realistically
  composite — see ADR 0048 for the full list and what was deliberately left
  out); absent (or `'normal'`) is today's unchanged alpha-over compositing. A
  new reversible `set_clip_blend_mode` timeline operation sets or clears a
  clip's blend mode, and is meaningful only on clips with something composited
  beneath them (e.g. an `overlay`-track clip) — documented, not schema-
  enforced, the same scoping `crop`/masks already use. **This is a
  foundation-layer capability only** — nothing is user-reachable yet; the
  Python renderer and editor UI wiring are separate follow-ups (see
  `plan/PLAN.md` H1.2, ADR 0048).
- **Clips can now carry a constant playback speed (2x, 0.5x slow-mo, etc.) —
  schema + patch-engine capability only, no editor UI or render support yet
  (schema v6, plan H1.2).** The project schema's `Clip.speed` is an optional
  constant playback rate; absent (or `1`) is today's unchanged 1:1 timeline/
  source-duration behavior. A new reversible `set_clip_speed` timeline
  operation recomputes a clip's timeline duration from its (untouched) source
  range and the new speed, and the patch validator now rejects any clip whose
  start/end/source-range/speed disagree. **This is a foundation-layer
  capability only** — nothing is user-reachable yet; the Python renderer and
  editor UI wiring are separate follow-ups (see `plan/PLAN.md` H1.2,
  ADR 0046).
- **Render engine can now actually composite a clip's blend mode (multiply,
  screen, overlay, darken, lighten, and more) — engine capability only, no
  editor UI yet (schema v8, plan H1.2).** The Python renderer mirrors the
  project schema's `Clip.blendMode` (bumped from the schema-only slice above)
  and applies it: a clip's picture is now blended against whatever is
  composited beneath it (e.g. an `overlay`-track clip over a base video
  track) using standard per-channel blend-mode math, still respecting the
  clip's own opacity/mask; a clip with no `blendMode` (or `'normal'`) renders
  exactly as before (byte-identical), and a clip with nothing beneath it (e.g.
  the sole clip on a base video track) is a documented no-op, not a crash.
  **This is still an engine/render capability only** — there is no editor UI
  to set a clip's blend mode, so nothing is user-reachable from this change
  alone; wiring the Inspector UI is a separate follow-up (`plan/PLAN.md`
  H1.2, ADR 0048).
- **Render engine can now actually time-remap a clip's constant playback
  speed — engine capability only, no editor UI yet (schema v6, plan H1.2).**
  The Python renderer mirrors the project schema's `Clip.speed` (bumped from
  the schema-only slice above) and applies it: a 2x-speed clip's footage
  plays back in half the timeline time, a 0.5x slow-mo clip stretches across
  twice the time, and a clip with no `speed` renders exactly as before
  (byte-identical). Sped-up/slowed-down audio is time-remapped along with the
  picture, which — a known, documented tradeoff — pitch-shifts it (no
  pitch-preserving time-stretch exists in this codebase yet); see ADR 0046's
  addendum. **This is still an engine/render capability only** — there is no
  editor UI to set a clip's speed, so nothing is user-reachable from this
  change alone; wiring the Inspector UI is a separate follow-up (`plan/PLAN.md`
  H1.2).
- **Render engine can now actually crop a clip to a rectangular window into its
  source frame — engine capability only, no editor UI yet (schema v7, plan
  H1.2).** The Python renderer mirrors the project schema's `Clip.crop`
  (fractions 0..1 of the source frame, matching the existing mask-bounds
  convention) and applies it via MoviePy's crop effect before any scale/
  transform/mask, so a cropped clip's mask geometry and letterbox fit are
  computed against the cropped frame, not the original one; a clip with no
  `crop` renders exactly as before (byte-identical). **This is still an
  engine/render capability only** — there is no editor UI to set a clip's
  crop, so nothing is user-reachable from this change alone; wiring the
  Inspector UI is a separate follow-up (`plan/PLAN.md` H1.2, ADR 0047).
- **Style your captions — font, color, outline, position, and a one-click
  preset — and it's saved with your project, undoable like any edit (plan
  H1.1, now fully end-to-end).** The Captions panel's template gallery, size
  slider, color swatches, and position buttons now edit the currently
  **selected** caption (click a caption in the list to select it) instead of
  only driving a live preview: each change applies immediately as a real,
  undoable timeline edit, and every caption remembers its own style. Selecting
  a different caption — or none — re-syncs the controls to what that caption
  actually has, so the panel never shows a stale style. This finishes the
  engine-only capability shipped earlier (see below): the render engine
  already knew how to burn styled captions, and now the editor UI can actually
  author them.
- **Render engine can now burn styled/animated ("karaoke") captions — engine
  capability only, no editor UI yet (schema v5, plan H1.1).** The project
  schema's `Clip.captionStyle` (font family/scale, text/outline color,
  top/middle/bottom position, a preset lookup mirroring the editor's built-in
  caption templates, and per-word `pop`/`karaoke-fill` highlight timed off the
  transcript) is now mirrored on the Python engine side and actually rendered:
  a caption clip with a `captionStyle` burns in with real color/outline/
  position, and one with word-highlight enabled animates the active spoken
  word per frame. A caption clip with no `captionStyle` still renders exactly
  as before (byte-identical), so no existing project's export changes.
  **This is an engine/render capability only** — the caption editor UI does
  not yet expose any way to set a `captionStyle` from the app, so nothing is
  user-reachable from this change alone; wiring the UI to author styles is a
  separate follow-up (see `plan/PLAN.md` H1.1, ADR 0045, ADR 0011).
- **Export now asks where to save the video, instead of always saving it to a
  fixed folder.** As soon as an export finishes rendering, a native Save dialog
  opens so you can pick the destination and file name yourself; if you dismiss
  it, the render is still safe and a **Save As…** button appears so you can
  save it anywhere afterwards. Nothing changed about how (or where) the engine
  itself renders — it still renders into the project's own folder first — this
  just adds the missing step of copying the finished file to wherever you
  actually want it.
- **See what an AI edit actually changes before you accept it (plan H1.5/J3).**
  A proposed edit's diff card in the AI sidebar now has a **Show preview** toggle
  that plays a real before/after video comparison — the same HTML-video preview
  the live editor uses, not a separate render — instead of leaving you to accept
  or reject an edit from an op summary alone. Hold the **Hold for before** button
  (or the `b` key) to see the original at the same playhead position; release to
  spring back to *after*, with a persistent Before/After pill so you always know
  which one you're looking at. Scrubber tick marks show exactly where the edit
  touched the timeline, and the player auto-seeks to the first changed region on
  open. An **Approximate** badge appears when a clip's before/after duration
  differs at your current playhead, so the comparison never overclaims precision
  it doesn't have; edits without a computed diff keep the old disabled Preview
  stub rather than a misleading toggle. Accept/Reject/Jump-to-timeline are
  unchanged — the preview is strictly read-only and can never itself modify your
  project.
- **Solo a track to hear it by itself (plan J2/H0.4).** Every track header now
  has a headphones button next to mute/lock/hide: click it to solo that track
  — every other track goes quiet in the preview while you listen, and clicking
  again (or soloing a different track) brings everything back. It's just for
  listening as you work: soloing never touches your project file, never shows
  up in undo/redo, and never changes what actually gets exported — if a track
  is soloed and you close without un-soloing, nothing about your edit changed.
  Soloing a track also lets you hear it even if you'd separately muted it, so
  you can quickly check a muted track without unmuting it first. The rest of
  the timeline's look was also checked against the design refresh below and
  found already consistent — dark mode is unaffected either way.
- **Light theme, and the workspace panels got a behind-the-scenes rebuild (plan
  J1/H0.4).** Settings → Display now has a **Theme** control (System / Light /
  Dark) — System follows your OS, and the choice sticks across sessions. Every
  color in the editor (panels, timeline, clips, buttons, text) now has a proper
  light counterpart designed to match the same visual hierarchy as dark mode —
  surfaces still step from base to elevated, text still fades from primary to
  muted, one accent color for actions/selection — instead of just inverting
  dark mode. The video preview stays a neutral dark surround in both themes
  (standard practice in professional editors, so footage/skin tones are never
  judged against a bright white background). Dark mode itself is unchanged
  pixel-for-pixel — nothing about today's look moves. Separately, the
  resizable/collapsible side panels and the timeline dock — drag to resize,
  collapse to a thin strip and back, remembered the way you left them — now
  run on a shared, more maintainable component internally; every drag,
  collapse, and expand behaves exactly as before (verified against the full
  existing test suite, including the end-to-end browser tests), it's just
  built to last as we keep rebuilding the rest of the editor's look (the
  timeline is next).
- **Perceived-latency + parallel "what's running" view (plan P8.1/P8.2).** The AI
  sidebar's event pipeline already computed a `view.tasks` field (folded from
  `task_started`/`task_finished`/`effect_progress`) so the UI could show several
  running DAG tasks at once, but no component read it. A new `TaskRunView`
  component renders `view.tasks` as simultaneous cards grouped by running vs.
  settled — two tasks that are both mid-flight (e.g. finding beats and finding
  scenes) now render side-by-side as visibly concurrent instead of a misleading
  sequential list, with settled tasks folding into a quieter trailing row.
  Mounted in `AiSidebar` as a strictly additive affordance: it renders nothing on
  every run today (no live driver emits `task_started` yet), so every existing
  sidebar behavior — tool cards, plan checklist, diff review, history,
  resume/retry — is unchanged. Also confirmed (with a new regression test, no
  code change needed) that the run indicator already appears within one frame of
  hitting Send, before the model resolves anything: every streaming method
  emits its first status update before any `await`, and the sidebar's
  frame-coalescing batcher delivers it on the very next animation frame. See
  `plan/AGENT-NATIVE-COMPLETION-PLAN.md` P8.1/P8.2 (P8.3–P8.7 — prefetch, Cmd+K,
  preview-first review, apply-as-you-go, context chips — remain deferred).
- **Runs are now priced, replayable, and recovery-aware (plan P7.1/P7.2/P7.3/P7.4).**
  `cost-meter.ts`, `replay.ts`, and `recovery.ts` were built and unit-tested but had zero
  live callers — every real run priced $0 and could not be replayed or recovered except
  ad-hoc. `AiResponse.usage` is now populated by every provider whose response actually
  reports a real token count (never fabricated for providers that don't); a recipe run's
  cost is asserted **exactly** `{tokens: 0, usd: 0}` (it has no model tasks), while a
  planner/agent run prices real usage, including a rejected/retried model attempt, not
  just the winner. The sidebar surfaces this in **creator language only** (lens §2.5.6):
  a new "Instant · no AI needed" / "AI edits used this session" chip replaces the old
  coder-brained "Recipe · 0 tokens" one; raw token/$ numbers appear **only** behind a new,
  off-by-default "Show AI usage details" toggle (Settings → AI → Routing). `Orchestrator`
  gained an opt-in `recordEffects` option (off by default): when set, a
  `streamRecipe`/`streamPlannedEdit` run's effects are captured via
  `createRecordingEffectRuntime` and handed to a caller-supplied `onRecording`, provably
  replayable afterward via `createReplayEffectRuntime` with **zero** provider/host calls (a
  new determinism regression test proves this end to end). `plan-driver.ts`'s model tasks
  now catch a thrown model-effect error (previously an unhandled crash) and consult
  `recoveryFor`'s saga recovery table for retry-with-backoff, falling back to an honest
  failure once the table's own retry budget is exhausted — the table is the source of
  truth for this decision now, not a hardcoded loop. NOTE: the plan's example phrasing "AI
  edits used this month / on your plan" became **session-scoped** wording — there is no
  real plan/billing/quota concept in this codebase, so a monthly-limit framing would itself
  be a fabricated number. See `plan/AGENT-NATIVE-COMPLETION-PLAN.md` P7.1–P7.4 (P7.5, a
  tracer/telemetry dev panel, is explicitly deferred).
- **Analysis-engine reachability + graceful offline degradation (plan P5.1/P5.2/P5.3).**
  An unset `VITE_FRAMEPILOT_PYTHON_API_URL` used to silently disable `analyze_silence`/
  `detect_scenes`/`detect_beats` in the browser dev server with no indication why. Adds
  `apps/web-editor/.env.example` documenting the var (defaults to the desktop app's own
  `127.0.0.1:8765`), a dev-mode-only console warning when it's unset, and a new
  `EngineStatusChip` in the AI sidebar that probes the sidecar's `/health` on mount and on
  window focus and shows unknown/reachable/unreachable *before* you ask for a beat-sync
  montage — pairing with the existing "model not ready" banner. Settings now labels
  **Ollama** "Offline · no network required" so it reads as the first-class offline model
  option it already was (Ollama is a model provider only; analysis still needs the sidecar
  — never routed to Ollama). See `plan/AGENT-NATIVE-COMPLETION-PLAN.md` P5.1/P5.2/P5.3.
- **Semantic Index ingests real analysis + structured slice retrieval (plan P4.1/P4.2).**
  `buildSemanticIndex`/`semanticIndexFor` now accept an optional analysis-results bag and
  map a real `detect_scenes` → `shots`, `analyze_silence` → `silences`, `detect_beats` →
  `beats`, translated from the analyzed asset's source-media time into timeline time
  through every clip that actually places it — an unplaced asset honestly contributes
  nothing, never a fabricated placement. The index is now cached per (project snapshot,
  analysis-bag) pair, not just per project. A new `getSlice(index, { timeRange?, layerId?,
  kinds? })` (`kernel/semantic-index/semantic-index-slice.ts`) filters the index down to
  what one step needs ("dialogue 12–18s", "the beat grid"); `EditProposer`'s `slice` field
  is now real sliced data — this run's own already-completed analyses, scoped by an
  optional `timeRange`/`layerId`/`kinds` on the plan step — instead of an ad hoc single
  upstream value, and the Planner's request also carries the real project-derived slice
  alongside its existing cardinality summary. Closes P3.1's known gap: a live proposer can
  finally reason over concrete, already-detected shots/beats, not just bare counts. See
  `plan/AGENT-NATIVE-COMPLETION-PLAN.md` P4.1/P4.2.
- **Transcription (ASR) — the AI gains hearing (plan H0.1).** `transcript` was previously
  populated only externally; nothing produced it. Adds a local-first, configurable speech-to-text
  path: `framepilot_engine/audio/asr.py` shells out to a local `whisper-cli` (whisper.cpp)
  binary for real, per-word timestamps (never fabricated), with explicit `base.en` model setup
  (`framepilot setup-asr` / `POST /asr/setup`, SHA256-verified) and a content-hash transcription
  cache; a new reversible `set_transcript` editor-core operation; an `ai-sdk` ASR provider
  abstraction (`LocalWhisperCliClient` default, opt-in hosted `GroqTranscriptionProvider` — sends
  audio off-device, disclosed) and a `transcribe` AI tool (TS + Python mirror); a minimal
  Settings → AI → Providers → "Whisper / Speech-to-text" section (provider picker, local model
  status + Set up action, hosted off-device disclosure). Wiring `transcribe` to auto-run on
  import is a follow-up. See `plan/FRAMEPILOT-AI-PRODUCT-PLAN.md` H0.1.
- **Model-tier routing, live (plan H0.3 / P3.4).** Model calls now dispatch per
  declared proposer tier instead of always calling one injected provider:
  `IntentParser`/`Critic` run on the small tier, `Planner`/`EditProposer` on mid,
  once a tier is explicitly configured (Settings override or a
  `FRAMEPILOT_TIER_*_PROVIDER`/`_MODEL` env var). Undialed deployments keep
  today's exact behavior — every tier collapses to the single configured
  provider, never a silently-constructed unconfigured client, never a hard
  failure. See `plan/AGENT-NATIVE-COMPLETION-PLAN.md` P3.4.
- **`groq` provider — fast open-weight inference via Groq.** A new AI provider (Llama,
  GPT-OSS, Kimi, … on Groq's LPU hardware) behind the shared OpenAI-compatible adapter, so
  it streams and tool-calls exactly like the other providers. Add a `GROQ_API_KEY` in
  Settings → AI (or the env) and pick a model (defaults to `llama-3.3-70b-versatile`). See
  [docs/guides/ai-providers.md](docs/guides/ai-providers.md#groq).
- **`list_assets` AI/MCP tool — a focused read of the media bin.** Returns the project's
  `{ assets, folders }`, optionally filtered by `kind` (video/audio/image) and/or
  `folderId`. A cheaper, targeted alternative to `get_project_state` when an agent only
  needs the media library. Registered in the canonical tool registry (TS + Python mirror),
  so it is advertised over MCP automatically. See
  [docs/api/ai-tools.md](docs/api/ai-tools.md).
- **`google` provider — Google Gemini Developer API (AI Studio).** Reaches Gemini over the
  native Gemini REST endpoint via raw `fetch` (no vendor SDK), authenticated with a pasted
  `GOOGLE_API_KEY` in the `x-goog-api-key` header; streams and tool-calls like the other
  providers. Optional `GOOGLE_BASE_URL` overrides the endpoint. Defaults to
  `gemini-2.5-flash`. See
  [docs/guides/ai-providers.md](docs/guides/ai-providers.md#google-gemini).

### Changed
- **AI runs are no longer bounded by a clock.** The 60-second connect timeout, the
  180-second idle timeout, and the desktop's 30-minute per-run cap are all disabled by
  default. A run against a slow or remote backend — e.g. a self-hosted Ollama reached
  over an ngrok tunnel, or a large local model that loads cold — can now take many
  minutes to first response and run for over an hour without being aborted. A run ends
  only when the model/transport finishes, a real connection error occurs, or you press
  **Stop**. (A dead socket no longer self-heals on a timer, so use Stop to cancel a run
  that is genuinely stuck.)

### Fixed
- **Exporting a video no longer fails with a 500 error after the render
  actually finishes.** The engine's completion log line referenced a field
  (`status`) that doesn't exist on a render job (it's `state`) — this crashed
  the request right after your video had already rendered successfully, so
  every export was reported as a failure even though the file was fine.
- **The AI editor no longer invents media that isn't there.** When your project had more
  than a couple of clips in the media bin, the assistant would sometimes try to add clips
  that pointed at made-up files (you'd see a wall of "Unknown asset" rejections and no
  edit). The cause: after the assistant looked up your media list, we were only handing it
  back the first couple of hundred characters of that list — so it never actually saw most
  of your files' real names and guessed at them. It now receives the complete list of your
  media (and timeline) ids every time it looks, so it references real clips instead of
  guessing, and long libraries are summarized honestly ("300 shown, 100 more — narrow your
  search") instead of being silently cut off.
- **Clicking "Set up" for the local Whisper model no longer shows a raw "Method Not
  Allowed" error.** The local engine wasn't answering the browser's preflight request
  correctly, which is what caused the error. If the local Whisper program still isn't
  installed on your machine, or setup still doesn't succeed, you'll now see a popup
  explaining why with a link to a new step-by-step setup guide, instead of a bare error.
  External links (like that guide) now correctly open in your default browser.
- **LUT color grades now actually apply at render time.** An `apply_color_grade` patch with
  `type: "lut"` validated and applied to the timeline, but the render compiler never loaded
  or applied the referenced `.cube` file — the pure LUT parser/applier existed
  (`render/color.py`) but nothing called it. A `lut` effect's `path` param is now
  sandbox-resolved against the project directory (same sandbox every asset path already
  resolves against) and applied via trilinear interpolation per frame; a missing/invalid file
  or a path escaping the sandbox raises a clear, typed `CompileError` instead of silently
  rendering ungraded. Proven by a new golden test that renders a red source through an
  inverting LUT and checks the output is cyan.
- **Text/title overlays now actually render.** `add_text_overlay` clips validated and applied
  to the timeline (they survived save/undo) but the render compiler silently skipped every
  clip of kind `text` — an edit that "applied" without ever rendering. The compiler now burns
  the overlay's authored text into the export, centered in the frame, via a new
  `framepilot_engine/render/text_overlay.py` renderer (honors optional `fontSize`/`color`
  params for a future style UI). Proven by a new golden test that renders with and without an
  overlay and diffs the frame.
- **Drag-select on the timeline now works from anywhere empty.** Dragging a rubber-band box
  over clips (like selecting files on Windows/macOS) did nothing in a real project: the
  marquee only started on the `.tracks` background, which is exactly as wide as its clips and
  fully covered by them — so there was no empty pixel left to grab. The gesture now lives on
  the full-width lane viewport, so a band-select can start from any empty space (right of the
  clips, an empty lane, below the last track) and drag across clips to select them, then
  delete or drag the whole group as one. Clicking a clip, seeking on the ruler, and dragging
  a single clip are unchanged.
- **Reasoning models no longer dump raw `<think>` chatter into the answer.** With a
  reasoning model (DeepSeek-R1 and friends via Groq, GitHub Models, OpenRouter, NVIDIA, or
  Ollama), the model's chain-of-thought was landing inside the assistant reply as an
  unformatted wall of text — sometimes with a literal `<think>…</think>` tag on screen —
  which also stopped the real answer from rendering as clean Markdown. FramePilot now
  separates a model's thinking from its answer at the source: a dedicated
  `reasoning_content`/`reasoning` field, an inline `<think>` block (even when the tag is
  split across streamed chunks), and Anthropic extended-thinking all flow into the
  collapsible **"Thinking…" / "Thought for Ns"** panel, while the reply itself stays clean,
  properly-formatted Markdown.
- **Preview playback no longer hitches at every cut.** Jumping between clips could hold
  the picture on a single frame for a few milliseconds at each cut — a stutter felt even
  when clips were far apart. The program monitor already pre-loads upcoming clips into a
  pool of `<video>` elements, but the incoming element was still *paused* at the moment of
  the cut, and the browser's `play()` takes a frame or two to spin its decoder back up —
  painting a static frame in the meantime. The monitor now **pre-rolls** the next clip:
  shortly before a cut it starts that element playing (silent, off-screen) and seeks it
  back so it reaches its in-point exactly at the cut, so the swap lands on an
  already-moving picture with no freeze and no skipped or repeated frames. Clips whose
  source begins at 0 (untrimmed) have nothing to seek back into and are unaffected — the
  remaining case a future decode-ahead compositor would close.
- **Agent mode no longer spins on analysis without ever editing.** When a request
  (e.g. "build a 75-image montage beat-synced to 15s") sent the agent to inspect and
  analyze the project, it could keep calling read-only tools turn after turn —
  re-running the same analysis with a slightly different argument each time (e.g.
  `detect_beats` at a new sensitivity) — and finish the whole run having placed no
  clips. The loop's spin guard only caught a call repeated *verbatim*, so varying an
  argument defeated it. Two root fixes, applied to both the streaming and non-streaming
  agent paths: (1) the run now stops after a bounded number of consecutive no-edit
  turns, and (2) once the model has inspected/analyzed, the per-turn instruction
  escalates to require a timeline edit and forbid further analysis (its results are
  already in the action log). An agent asked to build a montage now commits to placing
  the clips instead of endlessly gathering data.
- **Ollama could not be selected on desktop** (`Invalid AI provider: ollama`). The
  main-process request validator kept its own provider list that hadn't been updated,
  so it rejected Ollama runs before they reached the provider. Fixed, with a test that
  guards the full provider roster against future drift.
- **The agent's plan is a clean checklist again — its narration stays in the
  chat** (agent-native UX, Phase C1). When the assistant drafted an up-front plan,
  its intro sentence and any "Would you like me to proceed?" question were being
  turned into todo rows, so the checklist read as a mix of steps and prose and the
  run could stall on a question buried in the list. The plan draft is now split at
  its source: only the concrete numbered edits become the todo ledger, while the
  intro and any question are surfaced as a normal chat message you can answer.
- **The AI sidebar now tells you when a run changed nothing** (orchestration
  kernel, K4.1). A request the assistant only *read and planned* — or one that
  needs the analysis engine (silence/scene/beat detection) that isn't reachable
  in the browser — used to end on a green "Self-check: Passed" even though the
  timeline was untouched. Editing runs that apply no edit now end with an honest
  note explaining why (rephrase, or run the desktop app / configure the Python
  sidecar). Read-only questions asked in Agent mode are answered directly instead
  of driving the full agent loop.

### Added
- **Run FramePilot's AI locally with Ollama.** Ollama joins the provider list in
  Settings → AI, alongside a **Server URL** field (defaults to
  `http://localhost:11434/v1`) so you can point at any local or remote daemon, and a
  model field (defaults to `llama3.2`). No API key is required for a local server —
  Ollama shows as **Ready** immediately; the optional key is only for a
  remote/proxied daemon. Works on both desktop and the browser dev build, over the
  same OpenAI-compatible streaming path as the other providers.
- **The professional-editing verbs now run deterministically, end to end — no
  model call** (orchestration kernel, AGENT-NATIVE-COMPLETION-PLAN P1–P2). The
  recipes are live: a recognised command compiles to a task graph and executes on
  the kernel with **zero tokens**, instant and reviewable, instead of driving the
  LLM agent loop — with a subtle "Recipe · 0 tokens" chip so the win is visible.
  **Remove silence** detects the gaps with the engine and ripple-deletes them;
  **add captions** turns the transcript into a caption layer; **improve pacing**
  cuts the detected dead air; **add hook** trims the dead lead-in so the video
  opens on the first word; **punch in** adds an animated zoom. Every edit is
  validated and fully reversible (Undo restores exactly). **Export for Reels**
  routes to the Export dialog (a render, not a timeline edit). Runs on both the
  browser (with the Python sidecar) and the desktop app; when the analysis engine
  isn't reachable a run makes no edit and says why, rather than pretending it
  worked.
- **Configurable model-tier routing — now in the UI** (orchestration kernel,
  ADR 0043). The AI kernel routes cheap roles to a small model, composition to a
  mid model, and reserves the frontier tier for genuine need. Each tier's
  provider + model is now editable in **Settings → AI → Model tiers** (a picker +
  model field per tier), so you can retune cost and speed without touching a
  config file. An in-app override wins over the environment override
  (`FRAMEPILOT_TIER_{SMALL,MID,LARGE}_{PROVIDER,MODEL}`), which wins over the
  built-in default — each field resolved independently, and an unrecognised
  provider is ignored rather than crashing the AI path. See
  [ai-providers.md](docs/guides/ai-providers.md).
- **Beat-synced montages now run on a live, parallel planning path** (orchestration
  kernel, AGENT-NATIVE-COMPLETION-PLAN P3.1). A request like "make a montage cut
  to the beat" now runs beat detection and shot detection **at the same time**
  instead of one after another, picks up the strongest shots with one focused
  model decision, and lands every cut exactly on a beat — deterministically, with
  the model consulted a small, bounded number of times rather than once per step
  of a long back-and-forth. Other requests keep working exactly as before; this
  new path only engages in Agent mode for a request it fully recognises, and
  quietly falls back to the existing assistant otherwise.
- **The fast planning path now handles more than montages** (orchestration
  kernel, AGENT-NATIVE-COMPLETION-PLAN P3.2). The live planning path from above
  no longer recognises just one scenario — any request Agent mode can break into
  known steps (an analysis, one focused edit decision, and a review) now runs
  through the same fast, bounded-model-call path instead of the longer
  back-and-forth loop. Anything it doesn't yet recognise still falls back
  exactly as before, so nothing regresses.
- **The router recognises more editing verbs deterministically** (orchestration
  kernel, ADR 0043). The zero-token classifier recognises **remove silence**,
  **add captions**, **improve pacing**, **add hook**, **punch in**, and **export
  for Reels** and routes each to its recipe with no model call — with natural
  phrasing and parameters understood (e.g. "aggressively tighten the pacing",
  "punch in 1.5x", "export a 1:1 square version"). These now *execute*
  deterministically too (see the recipe entry above).
- **Cost meter for AI runs** (orchestration kernel, ADR 0043). Each model call is
  priced by the tier it ran on and tallied into a per-run ledger (tokens, dollars,
  and where the spend went by tier), and the scheduler can now enforce a **dollar
  budget** for a run in addition to task/token caps — the groundwork for keeping
  agent runs inside a predictable spend.
- **Cross-project memory, editable in Settings → Memory** (orchestration kernel,
  redesign §16.1, K5.1/K5.1b; ADR 0044). The AI's memory is split into scopes with
  the right lifetimes: what *this* project has learned (unchanged), plus new **user**
  memory — cross-project editorial defaults (target audience, brand/caption style,
  preferred pacing, favourite export platforms) a new project inherits and can override
  per field — and **workflow** memory. Edit these in a new **Settings → Memory** panel;
  they follow you across projects and are threaded into the model on both the browser and
  desktop builds. Stored locally (no secrets, no network).
- **Save a run as a recipe — "get cheaper as you teach it"** (orchestration kernel, K5.2).
  Run a command, then pick **Save as recipe** from the AI sidebar's ⋯ menu and name it: it
  becomes a deterministic, zero-token workflow that replays with **no model call** whenever
  you type its name. Only recipe-style commands can be saved (a planner run has no fixed
  replay yet, and the sidebar says so honestly). Manage saved workflows in Settings → Memory.
- **Instant, deterministic commands scale without prompt bloat** (orchestration kernel,
  K6.2). The tool registry gained capability/permission/cost metadata and **scoped
  descriptors**, so the AI can grow to 100+ tools while each turn still advertises only the
  handful it needs — keeping prompts small, fast, and cheap.
- **Sturdier, replayable agent runs** (orchestration kernel, K5.3). Agent runs now have a
  per-failure recovery policy (retry with backoff, fall back to a deterministic recipe or a
  cheaper model, route around a failed step, or pause honestly for review — never a faked
  ✅), a compacted conversation log, and **replay**: a recorded run reproduces exactly with
  zero model calls.
- **AI analysis tools now actually run** (ADR 0041). Agent-mode analysis calls
  (silence, scene cuts, and the new **beat detection** for beat-synced cuts)
  execute against the local engine and stream their real results back into the
  run — the tool card shows live elapsed time, the model uses the returned
  data on its next step, and Stop cancels the in-flight analysis (shown as
  "Stopped", never a checkmark). Without an engine connected the call fails
  honestly instead of pretending it ran. `detect_beats` reports beat
  timestamps plus an estimated BPM and is available from the AI panel and the
  MCP server.
- **Cursor-grade AI sidebar.** The agent's narration now appears as chat
  messages interleaved with its tool cards (instead of being folded into the
  reasoning panel); "Plan first" runs surface a live to-do ledger that checks
  steps off as they complete; the thinking shimmer settles into a real
  "Thought for Ns"; tool cards show a compact arguments line; and runs that
  applied edits close with a markdown report of what changed and what was
  skipped (and why).

### Fixed
- **Thumbnails-on zoom no longer lags the app** (ADR 0041). Each filmstrip
  source now decodes once app-wide into a bounded bitmap cache, each clip
  draws ONE canvas from those bitmaps instead of up to 16 re-rasterizing
  `background-image` tiles, and during a zoom gesture the strip freezes and
  redraws once on settle — the CapCut/Resolve behavior.
- **Collapsed side rails read as a quiet 24px edge.** The fat bordered strip is
  gone; the resize splitter hides while its rail is collapsed, and
  collapse/expand animates instead of snapping.

### Added
- **"Show thumbnails on timeline" setting** (Settings → Editing, default on).
  Turns the clip filmstrip picture layer off for very large projects — the hint
  explains thumbnails cost extra memory and decode work. When on, even sliver
  clips now draw at least one frame (the old 24px picture cutoff hid them).

### Fixed
- **Timeline zoom no longer degrades the whole app until restart.** Zoomed-in
  clips sized their waveform / filmstrip-placeholder canvases to the clip's
  full pixel width (easily 100k+ px — beyond browser canvas limits), pinning
  hundreds of MB of GPU memory per clip that was never reclaimed. Canvas
  backing stores are now clamped (8192 device px) and CSS-stretched.

### Changed
- **Film-scale timeline performance.** Clips, transition pills, cut affordances
  and ruler ticks are horizontally windowed: only the visible slice of the
  timeline (plus a quantized overscan buffer) mounts, so zooming, scrolling and
  dragging stay responsive on hour-long, thousand-clip timelines. Filmstrip
  frames also reuse DOM nodes across zoom instead of remounting per tick.

### Added
- **On-canvas transform controls (H4).** Click the program monitor to select the
  picture clip under the playhead; drag the bounding box to reposition and the
  corner handles to scale proportionally. Gestures live-preview and commit one
  validated, undoable patch (`add_keyframes` with the new mirrored `replace`
  flag — same-property/same-time keyframes update in place in both engines).
  The preview now also renders transform keyframes live during playback.
- **Project orientation presets (H5).** A canvas Select in the monitor
  transport: 16:9, 9:16, 1:1, 4:5, 21:9 (aspect-matched; non-preset canvases
  read as "Custom WxH"). Propagates to preview, guides, and render because the
  canvas is `project.resolution`.
- **Preview proxies end-to-end (H3).** Importing video now derives (or
  idempotently reuses) a low-res proxy via the sidecar
  (`.framepilot-derived/<digest>/proxy.mp4`); the monitor plays proxies while
  export still renders originals. Sources over
  `FRAMEPILOT_PROXY_MAX_DURATION_SECONDS` skip synchronous derivation.
- **GitHub Models + GitHub Copilot providers (H11).** OpenAI-compatible chat +
  SSE streaming; Copilot session-token exchange with caching, `gho_` fallback
  and actionable `ghp_` rejection. Configurable in Settings → AI (now the app's
  own Select) and via `GITHUB_MODELS_PAT` / `GITHUB_COPILOT_TOKEN`.
- **`reasoning_delta` stream event (H1).** Live reasoning now streams O(chunk)
  deltas (one canonical snapshot per line) instead of re-shipping the full text
  per token; `createConversationViewBuilder` folds event logs incrementally.
- **File → Home (H20)**, **Settings deep-link to the AI tab (H2)**, and a
  **desktop feature audit** (`reports/desktop-feature-audit.md`, H17).

### Added
- **Draggable text overlays.** Drag **Text** from the Overlays panel onto any
  timeline lane to create an overlay at the drop point. A selected overlay is
  editable on the canvas — drag to move, drag a side handle to resize its wrap
  box (text reflows), and double-click to edit the text inline. The Inspector
  gains a full **Text** panel (content, colour, font, weight, size, alignment,
  box width, position, background, in/out animation + duration). Styling lives in
  the text effect's open param bag (no schema migration) and the monitor renders
  a live styled preview with scrub-accurate in/out animation. Backed by a new
  reversible `set_effect_params` engine operation (apply/invert, 100% covered).
- **Rule-of-thirds composition grid.** A toggleable gridline overlay in the
  monitor (off by default) replaces the old 9:16 safe-area guides.
- **On-cut transition picker.** Clicking the **+** on a butt-joined cut now opens
  a picker of every transition (fade, cross-dissolve, push, zoom, blur) instead
  of silently inserting a default.

### Added
- **Apply mode (Manual / Auto) in the AI sidebar.** A dropdown beside the mode
  selector controls how proposed edits reach the timeline. **Manual** (default)
  keeps today's flow — each edit is a reviewable card you Accept or Reject.
  **Auto** applies every valid edit the instant the AI proposes it (still
  validated, still reverted by Undo). Each option carries a `?` help tooltip and
  an ⓘ beside the dropdown explains the control; the choice is remembered.

### Changed
- **Program monitor.** The letterbox background now matches the panel surface
  instead of near-black; the frame is contained with a pure-CSS technique so it
  reflows correctly on any resize and the grid/overlays track the picture. The
  preview element pool was widened (3→5) to reduce cut flicker on fast montages.
- **Header status.** Save/IO messages (e.g. "Saved to …") now appear in the
  header's title slot and fade out, instead of a separate floating toast.
- **Orientation menu.** Opens upward so it is no longer hidden behind the
  timeline dock.
- **AI orchestration efficiency.** Tool descriptors no longer carry the unused
  JSON-Schema `$schema` dialect URI, and plan-only turns advertise no tools —
  cutting per-turn token cost with no change to context budgets or behaviour.
- **AI sidebar (H2/H13).** Tool cards and Proposed Edits are accordions
  (collapsed by default, expansion remembered per run, animated without layout
  shift); the Stop button no longer blinks; the right rail opens on AI.
- **Header (H12).** Project title centered; the save state is a fixed-size
  status dot (label in tooltip/aria) — no layout shift on state changes.
- **Timeline (H6/H7).** Width-adaptive filmstrips (a sliver always shows one
  real frame — fixes thumbnails vanishing at low zoom), rAF-coalesced
  placeholder paints, `content-visibility` culling for off-screen clips, and
  mock-aligned tokens (light hairline playhead, 30px ruler, 5px clip radius).
- **Playback (H8).** Transcript and caption panels re-render only at word/cue
  boundaries; playhead queries run against a memoized O(log n) playback index.
- **Startup (H15).** The window appears only with a composed first frame
  (`ready-to-show`) and the shell fades in over the identical canvas colour.
- **Recents (H16).** Browser recents come from tiny per-project meta entries
  (sorted by last opened, top five) instead of parsing every project blob.

### Fixed
- **Editing text overlays from the preview.** Clicking a text overlay on the
  program monitor now selects **that overlay** (and opens its on-canvas
  move/resize/double-click-to-edit box) instead of falling through to the
  background clip. The overlay layer sits above the full-frame click target, and
  the overlay text is a proper keyboard-operable control.
- **Orientation menu rendered behind the preview / off-screen.** The canvas
  orientation dropdown (and every app dropdown) is now portaled with fixed,
  viewport-clamped positioning that auto-flips up/down, so it can't be clipped by
  the preview stage's containment or covered by the video. Its trigger height now
  matches the neighbouring transport buttons.
- **Tooltips overflowing the window.** Long tooltip text (the AI help/info hints)
  now wraps within a capped width and is clamped to stay on-screen, instead of
  running off the right edge.
- **Agent run that edits nothing but shows no reason.** In Agent mode a tool
  call whose operation the validator later rejected (e.g. a trim that would
  overlap its neighbour) still printed a "Trimmed clip …" activity row, yet the
  operation never entered the combined edit — so a run could show a wall of
  activity and end with **no proposed-edit card and nothing to apply**. Activity
  rows now appear only for operations that actually applied, and a run that
  lands nothing states plainly that no edits were applied and why, instead of
  ending silently.
- **AI sidebar text overflow.** Long unbroken strings (provider error JSON,
  asset ids, URLs) on error/tool/edit cards now wrap inside the card instead of
  spilling past its right edge; the review buttons wrap onto a second row in a
  narrow sidebar.
- **Phantom "Proposed edit · 0 operations" card.** A plan-only turn, a chat
  reply, or a run whose tool calls all failed (e.g. a provider 413) no longer
  renders an empty, un-reviewable proposed-edit card or inflates the batch
  "Apply all N edits" count.
- **Timeline zoom lag.** The thumbnail and waveform caches were unbounded and
  keyed by exact pixel size, so repeated zooming minted a fresh image every
  frame and leaked memory. They are now bounded LRU caches (evicted bitmaps are
  released), and waveforms bucket their width so nearby zoom levels reuse one
  bitmap — repeated zooming stays smooth.
- **Silent AI failures (H9).** Conversation autosave/delete/hydrate failures
  are now observable instead of unhandled rejections; Stop now aborts the
  session that actually started the run (switching provider mid-run previously
  orphaned the in-flight stream).
- **Preview flicker (H3).** Video→image cuts hold the last frame until the
  image decodes; a playhead gap no longer leaves a stale frame over the empty
  state.
- **Local project index (`@framepilot/ai-sdk/project-index`).** A Cursor-style
  local intelligence layer over the open project: entity lookup (clip / track /
  asset / effect by id), structural queries (by kind, type, time range),
  relationship queries (clips of an asset, effects of a clip), and text search
  (overlay/caption text, asset names). Memoized per immutable project snapshot
  with per-track sub-index reuse, so edits re-index only the touched tracks and
  deletions can never leave stale entries. `projectNames` and the context
  builder now read from it instead of re-walking the project per turn.

### Changed
- **Recent projects on the launch screen show only the latest five**, ordered by
  most recently opened.
- **Playhead handle has a generous invisible hit area** and a compositor-layer
  hint, so grabbing and sweeping it feels precise during playback.

### Fixed
- **Long AI runs no longer die with "The operation was aborted".** Four causes,
  all fixed: (1) the SDK's idle watchdog aborted its own controller and leaked
  the raw `AbortError` to the user — it now surfaces as the typed, retryable
  "idle timed out" provider error the retry layer handles; (2) the idle/connect
  budgets were too tight for extended-thinking turns (now 60 s to first byte,
  180 s between chunks); (3) the desktop hub's max-run cap (now 30 minutes, was
  10) ended long agent runs as a silent "cancelled" — it now ends them with an
  explicit "AI run exceeded the 30-minute limit" error the sidebar renders;
  (4) the agent's up-front plan and repair-pass `complete()` calls ignored the
  run's abort signal, so Stop could not cancel them — the signal now threads
  through to the upstream fetch, and an abort during those calls settles the
  run as *cancelled*, not failed.
- **Preview no longer freezes ~100-200 ms at every clip change.** The program
  monitor's 2-slot double buffer became a pooled player: a few persistent
  `<video>` elements each pre-load *and pre-seek* one upcoming clip, so a cut is
  an instant swap to already-decoded media. Same-asset trims — which the old
  front/back design deliberately skipped warming and therefore stalled on an
  in-file seek — now get their own pre-seeked slot. Cuts can no longer flash
  black: the monitor tracks per-slot readiness (which clip each element has a
  decoded, seeked frame for) and only switches the visible picture once the new
  clip's frame is actually paintable, holding the previous clip's last frame
  for the few milliseconds in between. Pressing play also runs through a
  **prepare-on-play gate**: playback holds briefly (with a "Preparing preview…"
  status) until the current clip *and* the warmed upcoming clips all have
  decoded frames, instead of opening with a stutter; a 2.5 s cap guarantees
  play can never hang.
- **Accepting an AI edit can no longer silently fail.** "Accept" (and batch
  "Apply all") committed through a fire-and-forget dispatch and then marked the
  card "Applied — use Undo to revert" and recorded *positive* learning into
  `aiMemory`, even when the store's validator refused the patch because the
  timeline had changed since the run started. Accept now goes through a new
  checked apply (`useEditor.applyPatchChecked`, re-validated against the CURRENT
  state); a refused patch shows an explicit "Couldn't apply — the timeline
  changed" state on the card, records no learning, and a batch stops honestly at
  the first edit that does not land.
- **One malformed tool call no longer discards a whole AI edit.** `streamEdit`
  aborted the entire run on the first invalid call, throwing away the other,
  valid calls. It now recovers per call: failures surface as warnings, the valid
  operations still become a reviewable diff, and the run only fails when *every*
  call was rejected.
- **Read tools now get the same junk-key tolerance as mutating tools.** A model
  padding `get_timeline({ projectId })` failed the read outright (and confused
  the loop); invented top-level keys are now stripped before validation on the
  AI path, while structurally wrong calls (non-object args) still fail loudly.
- **Playback no longer re-renders the editor 60×/s.** The playback loop
  dispatched `seek` into the reducer every animation frame, re-rendering the
  whole editor subtree (PreviewPlayer, Inspector, Transcript, CaptionEditor)
  per frame. The loop now advances only the playhead clock
  (`useEditor.seekTransient`); components that display the live playhead
  subscribe via `usePlayhead`, and pausing commits the clock position back into
  the reducer. Keyboard shortcuts read the live clock (`getPlayhead`), so
  split/nudge/paste act where playback actually is.
- **Startup no longer flashes.** The renderer paints the app's dark canvas from
  an inline critical style before the bundle loads, and the license check shows
  a branded FramePilot splash (mark + sweep bar, reduced-motion-aware) instead
  of a bare "Checking your license…" text swap.
- **A hallucinated extra argument no longer sinks a valid AI edit.** Weaker models
  routinely pad an otherwise-correct tool call with junk envelope keys (e.g.
  `manage_assets({ action, projectId, strategy })`), which the strict schema rejected
  wholesale (`Unrecognized keys: "action", "projectId"`) — so the agent read the
  timeline, tried to organize, failed, and finished with **0 operations / no changes**.
  The AI orchestration path now **strips unknown top-level keys** before validation and
  keeps the valid fields, so the edit applies. The registry schema itself stays strict
  (its own tests enforce that); only the AI boundary is tolerant.
- **Agent steps are no longer marked "failed" for doing read-only work.** A step that
  only inspects the project (get_timeline / detect_scenes / get_project_state) does real,
  successful work but produces no *edit*; the plan checklist wrongly showed it as a red
  cross while the tool cards below (correctly) showed green checks — confusing. A step is
  now a **cross only when a tool genuinely failed** or a produced edit was rejected;
  successful reads and legitimate no-ops show a check.
- **A run can no longer get visually stuck "in progress."** If a provider/network call
  threw mid-run, the header kept spinning and the "Thinking…" panel kept shimmering even
  though the composer had re-enabled. Runs now **always settle** — surfacing the error,
  stopping the shimmer, and ending in a terminal status — even when a step throws.
- **AI tool calls no longer fail when a model serialises numbers as strings.** Several
  providers (NVIDIA NIM and other OpenAI-compatible models in particular) emit numeric
  tool arguments as JSON strings — `{"start":"5"}` instead of `{"start":5}` — which the
  strict tool schemas rejected wholesale with `expected number, received string`, so an
  otherwise-correct `add_clip`/`trim_clip`/`add_transition`/… failed almost every time.
  The tool registry now coerces string-encoded numbers (and `"true"`/`"false"` booleans)
  at the untrusted boundary while still advertising `number`/`boolean` in the JSON Schema
  and still rejecting genuinely non-numeric input. This is the fix for the frequent
  "Rejected add_clip: Invalid arguments" failures during agent edits.

### Improved
- **Tool-call cards are now collapsible accordions** with a short summary in the chat and
  the **full, untruncated** result in the "View details" popup (previously the popup also
  showed a truncated `…` preview). The reasoning panel no longer duplicates the plan
  checklist — it shows only the model's real words, and an empty reasoning row is hidden.
- **The AI sidebar now shows the model's real reasoning, streamed live.** Agent runs
  stream the model's own rationale into a "Thinking…" panel (with a shimmer while it
  arrives) instead of hardcoded placeholder lines; the panel auto-expands while thinking
  and collapses to a "Reasoning" summary once done.
- **No more fake progress percentages.** AI work has no measurable percentage, so the
  agent's "0%…100% / Done" bar is gone. In-progress states read as an indeterminate
  shimmer + activity (reasoning/plan/tools); the header shows a small loading spinner
  **only while a run is in flight** and nothing when idle or finished.
- **Clearer tool-call cards.** A tool's status is now an icon with a tooltip (spinner /
  check / warning / cross) rather than a text badge; each card shows a concise summary
  with a **View details** action that opens a popup containing the full input, result,
  logs, warnings, and errors, plus a **Copy** button. A failed plan step reveals its
  error on hover of its cross.
- **A calmer composer.** The message box now grows to fit multi-line input (keeping the
  add and send controls in place instead of clipping them), and the stop control is a
  clearer, pulsing danger button.

### Added
- **Interrupt and Resume a long agent run (checkpoint/resume, R3 C2).** When an agent
  run is stopped mid-flight, it now emits a resumable **checkpoint** — the operations
  already applied, the action log, and how many steps had completed — which rides the
  conversation event log (no new store, no project-schema change). The sidebar then
  offers **Resume**, which replays the kept edits and continues from the next step
  instead of restarting from scratch (the old behavior was Retry-only). The resumed run
  ends in one combined, reviewable diff covering both the earlier and the new edits, so a
  single Undo still reverts the whole thing. If the project changed under the run so the
  kept edits no longer apply, Resume says so and starts over rather than applying a stale
  patch. Available on the browser path; the desktop resume hand-off is a follow-up.
  `events.ts` + `orchestrator.ts` stay at 100% coverage (ai-sdk 328 tests).

### Improved
- **The streaming agent now runs the same robust loop as the non-streaming
  `agent()`.** Previously the app drove `Orchestrator.streamAgent` with no agent
  options, so it silently lost the blast-radius caps, the up-front plan, and the
  bounded self-repair that `agent()` already had — a long, multi-step run (e.g. a
  podcast edit) had none of those safety rails. `streamAgent` now honors
  `agentOptions` end to end: **blast-radius caps** (`maxOpsPerTurn`/`maxOpsPerRun`,
  R3 C1) reject a runaway turn with a diagnostic and stop a run that spends its op
  budget; **`planFirst`** (R3 C4) drafts an up-front plan (surfaced as a reasoning
  summary) and threads it into every turn; a **bounded Critic-driven repair pass**
  (R3 C3) runs once at the end when fixable findings remain, surfacing its edits as
  action cards; and the **Critic self-check** is surfaced as a notice + one warning
  per failed check (never faked). The browser `AiSession` now forwards `agentOptions`
  and the current `selection` to the run, so context is scoped on large projects
  (R2 B3) and a UI control can drive plan/repair/duration-target. `Orchestrator.agent`
  and `review` were refactored onto one shared `critiqueOptions` builder so the
  self-check behaves identically on every surface. No project-schema change, no new
  dependency; `orchestrator.ts` stays at 100% coverage (ai-sdk 316 tests).
- **Desktop AI is now in sync with the browser path (cross-surface parity).** The
  `AiStreamRequest` IPC was **additively** extended (`@framepilot/shared-types`) to
  carry conversation **history**, the timeline **selection**, and **agent options**
  (plan-first / blast-radius caps / auto-repair / duration target). The main process
  validates each field from the untrusted renderer (bounded history window, finite
  non-negative selection with `start ≤ end`, allowlisted target platform) and threads
  history + selection into the model context and agent options into the loop — so the
  packaged Electron app gets the same **multi-turn coherence**, **selection-scoped
  context**, and **robust agent** the browser path has, instead of only project +
  prompt. No project-schema change, no new dependency; the new stream module stays at
  100% coverage (desktop 172 tests).
- **Anthropic prompt-caching on the stable prefix.** The Anthropic provider now marks
  the stable prefix — the tool schemas + the system contract — with an `ephemeral`
  cache breakpoint (on the `system` block, or the last tool when no system is present),
  so Anthropic reuses it across turns instead of re-billing/re-processing it every turn.
  On a long, multi-turn run (e.g. a podcast agent) the identical tool schemas dominate a
  turn's fixed cost, so this is a real cost + latency win. The per-turn timeline/
  transcript/prompt lives in the user message and is deliberately not cached. No new
  dependency; NVIDIA (no equivalent) is unchanged; `anthropic.ts` stays at 100% coverage.
- **Agent mode gained a "Plan first" control.** The sidebar now shows a plan-first
  toggle in Agent mode (on by default), wired to the new `agentOptions` end to end
  (browser + desktop): the agent drafts a step-by-step plan before editing and follows
  it, which — together with the blast-radius caps and self-repair above — makes a long,
  multi-step edit (e.g. a full podcast) legible and controllable. Hidden in Chat/Edit
  modes (web-editor 625 tests).

### Fixed
- **License key activation now works in the desktop app.** Activation always failed with
  an "uid too long" error from Freemius because the app generated a 36-character device id
  (a standard UUID includes hyphens) while Freemius caps the id at 32 characters. The app
  now generates a 32-character id, and any device that already stored an over-long id
  heals itself automatically the next time it activates — no reinstall needed.
- **Pricing "Start editing" buttons now open checkout.** The subscribe buttons could
  silently do nothing when the site was built without the Freemius checkout keys in the
  environment. They now reliably open the secure Freemius checkout overlay — and if the
  overlay can't run (e.g. an ad/privacy blocker blocks it), the button falls back to
  Freemius' full-page checkout for the same plan instead of dead-ending.

### Security
- **Hardened license activation against tampering.** The desktop app now stores your
  license in an encrypted, device-bound file instead of plain text, so it can't be
  hand-edited to fake a paid license. A tampered or copied license file safely locks the
  app until you activate a real key, and existing activations upgrade automatically the
  next time you're online — no re-entry needed.

### Added
- **Customer-facing changelog on the marketing website + a `changelog-maintainer`
  agent.** The website now has a `/changelog` page (`apps/website/src/app/changelog/`)
  driven by authored MDX in `apps/website/content/changelog/*.mdx`, loaded and
  validated by a typed loader (`src/lib/changelog.ts`, tags limited to
  New/Improved/Fixed) and rendered through the existing remark→rehype pipeline as a
  clean, gradient-free release timeline (date/version rail + tag chips). It is wired
  into the footer, ⌘K command menu, and sitemap. A new **`changelog-maintainer`**
  subagent + skill (`.agents/skills/changelog-maintainer/SKILL.md`,
  `.agents/agents/{claude,codex}/…`, opencode config) owns this page: it **translates**
  shipped user-visible changes from the developer `CHANGELOG.md` into plain-language,
  benefit-first entries and never leaks engineering detail or repo links. Tests:
  website 15 (added changelog loader spec). This changelog stays engineer-facing; the
  `/changelog` page is its customer-facing counterpart.
- **Marketing website: premium redesign + link cleanup.** The landing page was
  restyled toward a cleaner, cursor.com-like aesthetic — **all decorative gradients
  removed** (ambient aurora canvas, accent glows, gradient headline/shimmer, grid
  overlay, spotlight-glow cards, gradient hairlines/connectors); depth now comes from
  solid layered surfaces, hairline borders, and shadows alone. Removed the now-unused
  `AuroraCanvas`, `TiltCard`, and `useSpotlight` visual helpers. Removed all
  **GitHub/repo links** from the UI (footer icon + links, ⌘K item, download/docs page
  mentions) — downloads still resolve to the release feed; removed the **duplicate
  Pricing button** in the header (kept the nav link); and the author credit now links
  to **rojanacharya.com**. `pnpm typecheck`/`lint`/`test`/`build` green.
- **AI analysis tools `analyze_silence` + `detect_scenes` are now live** (no new
  dependency, no schema change). A new non-mutating **`analysis`** tool kind runs
  in the engine via the existing ffmpeg toolchain — never fabricated in-process:
  `analyze_silence` runs `silencedetect` and returns paired `{start, end, duration}`
  silent ranges; `detect_scenes` runs the ffmpeg scene score
  (`select='gt(scene,…)',showinfo`) and returns sorted scene-cut times. Both follow
  the render-validation design (injectable log-runner + a pure, 100%-testable parser)
  and their subprocess is bounded by `FRAMEPILOT_ASSET_MEDIA_TIMEOUT_SECONDS`. New
  sidecar routes `/analyze-silence` + `/detect-scenes`; the MCP server delegates via a
  new `AnalysisClient` (validate → save → sidecar) and the tools auto-surface over MCP;
  the TS registry mirrors the Pydantic args (parity guard green). `detect_faces` and
  `generate_mask` remain `available:false` (CV-dependency-gated). Tests: engine 473,
  ai-sdk 306, mcp-server 91; touched engine modules at 100% coverage.
- **Marketing website + Freemius licensing** (ADR 0036). A new statically-exported
  Next.js App Router site (`apps/website`) sells and distributes FramePilot: a
  conversion-focused dark landing page (announcement bar, hero with a CSS rendition
  of the editor, integrations, feature bento, how-it-works, demo video, pricing
  preview, FAQ, CTA), a `/pricing` page selling a **subscription — $25/month or
  $199/year** (~34% off, honest computed savings) via a **Freemius checkout overlay**
  with a Monthly/Annual toggle (`billing_cycle`), a full **`/docs` documentation
  site** (authored markdown in `content/docs/*.mdx`, build-time rendered, grouped
  sidebar + scroll-spy TOC + prev/next), a markdown `/blog` (SEO keyword-researched
  seed posts, JSON-LD, sitemap, robots, RSS), `/download` (OS-detected, resolves to
  the latest GitHub Release), `/thank-you`, and legal pages. The dark UI reuses the
  app's design tokens (Notion/Linear/Cursor) and adds a **dependency-free 3D layer** —
  an ambient aurora `<canvas>`, a perspective **tilt** on the product shot,
  pointer **spotlight** feature cards, and scroll **reveal** — all honouring
  `prefers-reduced-motion`. It is fully keyboard-navigable (skip link, ⌘K command
  palette, accessible FAQ) and ships an offline **OG-image + favicon/PWA-icon
  generator** (`scripts/generate-og.ts`, resvg). Pricing is **never hand-faked** — a
  build step fetches live Freemius **monthly + annual** prices
  (`scripts/fetch-pricing.ts`) with a typed fallback ($25/$199), and the JSON-LD
  `AggregateOffer` is fed from the same numbers. **The app is now 100%-paid:** an
  Electron **license gate** (`apps/desktop/electron/license/`) requires a valid
  subscription on launch — device-`uid` activation + daily revalidation with a
  **7-day offline-grace** window; a lapsed/cancelled subscription surfaces a
  dedicated **renew** screen (masked key + end date + renew CTA) while still
  accepting a different key. Three sandboxed IPC channels
  (`framepilot:license:{status,activate,deactivate}`) were added to the single-source
  contract; **the license key/token never cross the bridge** (only a masked status
  projection), and the AI/render/export handlers refuse when unlicensed
  (defense-in-depth). No project-schema change, no new dependency. Tests: desktop
  161, web-editor LicenseGate 6 (+renew), website 12 (billing-cycle/savings math);
  `pnpm typecheck`/`lint`/`test`/`license:scan` green.
- **Reliable AI transport + multi-turn context** (plan
  `AGENT-ORCHESTRATION-RELIABILITY.md` R0/R1/R2·B1, ADR 0035). A dependency-free
  reliability core (`packages/ai-sdk/src/reliability/*`) now wraps every AI provider:
  transient failures (429/503/network) are **retried transparently** with exponential
  backoff + jitter, honoring `Retry-After`; permanent ones (401/400) **fail fast** with
  a typed `ProviderError` whose `retryable` flag drives the sidebar's Retry affordance.
  A stalled stream is caught by a **connect/idle timeout** instead of hanging until the
  desktop hub's 10-minute cap. The policy lives in one `ResilientProvider` decorator
  wired at every surface (browser `createOrchestrator`/`createAiSession`/agent, desktop
  `getOrchestrator`) so all three inherit it identically. Providers emit token-`usage`
  chunks captured for a new `TurnTracer` seam. **Conversation history now reaches the
  model**: `buildContext` threads a bounded window of prior user/assistant turns, so
  "make it shorter" resolves its referent (web sidebar path; desktop threading is a
  follow-up needing the IPC contract to carry history). No schema, dependency, or IPC
  change; new pure-logic modules at 100% coverage.
- **Token-budgeted, tiered AI context** (R2 B2). Context is now assembled in priority
  tiers and, when it would exceed the model's window, the lowest-priority tiers are
  dropped first (transcript → timeline → memory → history → selection) — with an
  **honest `notification`** naming each trimmed tier, never a silent drop. A pure
  `estimateTokens` heuristic (≈4 chars/token, no dependency) drives it; the default
  budget is generous so small/medium projects are unaffected. Bounds prompt size (and
  latency/cost) for very large timelines.
- **Bounded agent-run context + blast-radius caps** (R2 B4 / R3 C1). The agent loop's
  fed-back action log is compacted (recent steps verbatim + a digest of older ones) so
  a long run's prompt stays bounded; new `maxOpsPerTurn` (40) and `maxOpsPerRun` (200)
  caps reject a runaway turn and stop a run that exceeds its operation budget, each with
  a clear diagnostic — the combined patch stays reviewable and nothing auto-applies.
- **Selection-scoped AI timeline context** (R2 B3). When an edit targets a selection,
  the timeline the model sees now shows the clips overlapping that range plus their
  immediate neighbours in full and collapses the rest to a count/span — keeping context
  relevant and bounded on large timelines instead of dumping every clip.
- **Bounded Critic-driven auto-repair + up-front agent plan** (R3 C3/C4). After an agent
  run, if the self-check reports a *fixable* finding (duration off target, no change
  made, audio clipping), the agent gets **one** bounded repair pass targeting only those
  findings — still human-approved, never auto-applied (opt out with `autoRepair:false`).
  Optionally (`planFirst`) the agent drafts a numbered plan up front, surfaced on the run
  and threaded into each step so it follows its own committed plan.
- **AI composer input starts flush after the "+" control** — removed the redundant
  horizontal padding on the composer textarea (the flex `gap` already spaced it), so the
  placeholder/caret no longer sits behind unnecessary leading whitespace.

### Changed
- **AI sidebar header restructured to a minimal layout.** The three-segment mode
  control (Agent/Chat/Edit) is now a single quiet dropdown showing the active mode
  with a one-line hint per option; New chat, History, and the active model/Settings
  link collapse into one overflow (⋯) menu; the run-status chip is hidden while idle
  so the header stays silent until something is happening. A not-ready model (no API
  key saved) is flagged with a small warning dot on the overflow trigger. Both menus
  reuse the existing accessible `Menu` primitive (Escape / outside-click / ARIA
  menu-button), so keyboard and screen-reader behaviour is preserved.
- **Editor no longer re-renders playhead-free panels on every seek.** Playback advances
  the playhead ~60fps and ruler-scrub moves it per pointer sample; previously each update
  re-rendered the whole workspace because the churning editor object was prop-drilled into
  every panel. The panels that don't display the live playhead (Media bin, Effects,
  Overlays, AI sidebar, toasts) are now memoised on every editor-state slice **except** the
  playhead, so a pure seek reuses their elements and React skips those subtrees — cutting
  the per-frame work behind the reported lag on the media/asset bin and side panels during
  playback and scrubbing. Live components (program monitor, toolbar timecode, timeline,
  inspector, transcript, caption highlight) still update on seek. Behaviour is unchanged;
  a `getPlayhead()` accessor keeps "insert/place at playhead" actions reading the live
  position. (No schema/engine change; view-state only.)
- **Timeline zoom and clip-drag are smoother under rapid input.** Cmd/Ctrl+wheel (and
  trackpad pinch) previously committed one zoom store-update per wheel event — a burst
  meant many whole-editor re-renders and lane rebuilds per gesture; the burst is now
  coalesced into one `setZoom` per animation frame (the point under the cursor still stays
  fixed). Dragging a clip previously rebuilt every lane on every pointer sample (high-Hz
  trackpads fire many per frame); a leading-edge frame throttle now caps that to about one
  rebuild per frame while keeping the drop position frame-accurate. The timeline overview
  minimap is memoised (and its geometry cached) so it no longer re-walks every clip on each
  playback frame, and the ruler ticks / duration are memoised out of the per-frame render
  path. No behavior change; view-state only.
- **The timeline and toolbar no longer re-render on every playback/scrub frame.** The live
  playhead now lives in a small dedicated clock store; the marker, the sr-only scrubber, and
  the ruler value subscribe to it directly, so a seek updates only those tiny nodes while the
  timeline, toolbar, and side panels stay put. The program monitor and its timecode still
  update live. Additionally, each timeline clip is memoised, so dragging a clip on a
  many-layer timeline re-renders only the clip being dragged instead of every clip on every
  layer. No behavior change; view-state only.

### Security
- **`/asset-media` derivation is now time-bounded** so a crafted or looping media file
  can no longer hang thumbnail/waveform/probe generation. A new env var
  `FRAMEPILOT_ASSET_MEDIA_TIMEOUT_SECONDS` (default **60s**, tighter than the 900s render
  ceiling) is threaded through the route into `inspect_media`, `extract_waveform`, and
  `generate_thumbnails`. On timeout the probe fails cleanly (HTTP 422) and
  waveform/thumbnail derivation degrades to `null` rather than blocking import. Touched
  modules (`config.py`, `media/derive.py`, `service.py`) at 100% coverage; no new
  dependency. (Add `FRAMEPILOT_ASSET_MEDIA_TIMEOUT_SECONDS=60` to `.env.example`.)
- **MCP server now steers external AI agents to its tools and stops leaking the project's
  filesystem path.** Running an external agent (e.g. Claude Code) against the FramePilot
  MCP server could result in the agent editing `project.fp.json` directly on disk —
  bypassing validation, atomic writes, and the reversible patch history — because the
  server sent no guidance and returned the absolute project path. The server now ships
  authoritative MCP `instructions` telling the client to make **all** edits through the
  validated, reversible tools and never to read/write the project file or media directly,
  and its session-tool results return a stable `projectId`/`projectName` instead of the
  absolute on-disk path. Tool descriptions (`get_project_state` and the session tools,
  including the Python mirror) were tightened to reinforce the required edit path. No
  schema change; the editing path (assemble → validate → commit → atomic save) and the
  path sandbox are unchanged.
- **MCP server hardened for safe use at scale** (ADR 0034). The loopback HTTP transport
  now validates both Host **and** `Origin` (closing a DNS-rebinding gap; 403 on a
  cross-origin request), caps the request body (413 past `FRAMEPILOT_MCP_MAX_BODY_BYTES`,
  default 4 MB) and returns 400 (not 500) for malformed JSON, and caps concurrent MCP
  sessions (503 past `FRAMEPILOT_MCP_MAX_SESSIONS`, default 64). **Optional bearer-token
  auth** is available and **off by default**: set `FRAMEPILOT_MCP_TOKEN` and every request
  must present a matching `Authorization: Bearer <token>` (constant-time compare) or get
  401 — unset preserves today's loopback-only behavior. `save_project` no longer silently
  overwrites external changes: it re-reads the file and raises a typed `conflict` error if
  the on-disk project changed since it was loaded (e.g. a GUI autosave), and the
  active-project pointer is now resolved through the path sandbox so a locally-writable
  pointer can't coerce the server into opening or saving a file outside the projects root.
  No schema change, no new dependency.

### Fixed
- **Agent mode no longer stops after a no-op "organize" step — it proceeds to the
  real edit.** When the media bin was already foldered, the agent's first turn
  (`manage_assets`) produced zero operations, and the loop treated any non-read turn
  that made no progress as a dead end — so the run halted at "Organizing assets → 0
  operations → no changes" without ever placing clips or editing the timeline. A turn
  that produces **no** operations (a no-op organize, a pure inspection, or a call the
  model can now retry from the surfaced error) no longer aborts the run; it continues to
  the actual edit. The loop still stops on a genuine dead end — real operations rejected
  by the validator/repeat-guard — and now also stops on *spinning* (a turn that repeats a
  tool-call signature that already made no progress), bounded by the step cap. A mutating
  tool that legitimately has nothing to do is surfaced honestly as "…— nothing to change"
  (a warning) instead of implying an edit happened, and the agent instruction now says to
  edit the timeline directly and only organize the bin when it is actually disorganized.
- **Conversation saves no longer crash with `ENOENT … index.json.<pid>.tmp` during
  agent streaming.** The atomic-write helpers (`temp file + rename`) built the temp path
  from the pid alone, which is constant within a process — so two overlapping writes to
  the same file (rapid conversation-index saves while the agent streamed) shared one temp
  file; the first `rename` consumed it and the second failed with `ENOENT`. Each in-flight
  write now uses a process-unique temp path (pid + monotonic counter); the final rename is
  still atomic (last write wins).
- **AI tool rejections now name the offending argument instead of a bare "Invalid
  arguments".** When the model called an editing tool with args that failed the tool's
  Zod schema (e.g. `add_transition` without `fromClipId`/`toClipId`, or an extra key
  under a `.strict()` schema), the orchestrator threw away the `ZodError` and surfaced
  only `Invalid arguments for "add_transition".` — so the review card showed "0
  operations / no changes" and, in agent mode, the model was fed a note with no field
  detail and could not self-correct. `ToolInvocationError` (and the agent-loop note for
  both mutating and read tools) now include the field-level detail from the validation
  error, e.g. `Invalid arguments for "add_transition": fromClipId: Required; toClipId:
  Required`. The misleading `add_transition` description ("Add a transition onto a
  clip") was also corrected to state it joins **two adjacent clips** and to list the
  required fields, so the model supplies valid args in the first place. Behavior of
  valid calls is unchanged.
- **Project parse no longer rejects engine-emitted `null` media (Zod↔Pydantic parity).**
  Opening a project could fail with `assets[N].media.thumbnailPaths: expected array,
  received null`. The Python engine derives `AssetMedia` with Pydantic (`str | None`,
  `list[…] | None`) and `model_dump(by_alias=True)` serializes an absent value as JSON
  `null` — not an omitted key — so live engine payloads and already-saved project files
  carry `thumbnailPaths: null` (and, for an asset with no derived media, `media: null`).
  The Zod schema used `.optional()`, which accepts `undefined` but not `null`, so the
  whole parse threw. `AssetMediaSchema`'s fields and `Asset.media` are now `.nullish()`,
  making "null == absent" an explicit part of the cross-language contract — it mirrors
  the Pydantic `| None` exactly (`project.schema.json` regenerated to `anyOf: [T, null]`;
  the schema-parity test unwraps the nullable wrapper). Readers already treat
  null/undefined alike via optional chaining. No data migration needed — existing files
  already conform.
- **Seamless cuts — the preview clock bridges each swap so the playhead never pins.**
  The double buffer removed the black-frame remount, but a sub-frame hitch remained:
  at a cut the freshly-swapped `<video>` sits paused at its in-point and takes a frame
  or two to spin up, and the clock rode its `currentTime` immediately — so the playhead
  froze for those milliseconds, a micro-stutter felt against steady music. The clock now
  rides the element's own clock **only while it is genuinely progressing** (playing, not
  seeking, past its in-point); every not-yet-progressing moment (a fresh swap, a seek,
  the initial play) is bridged with the wall clock, then hands back once the element is
  truly advancing (times agree to sub-frame → no visible jump). Steady single-clip
  playback still rides the media clock as the truth, so there is no cumulative drift.
- **Smooth montage playback — preview double-buffers video cuts (no more flicker).**
  A fast montage cuts between many *different* video files. The monitor mounted a
  fresh `<video>` at every cut, so each boundary flashed a black frame while the new
  element cold-decoded — constant flicker (and the remount jank also stuttered audio).
  The monitor now keeps **two persistent video slots**: the FRONT slot plays the
  active clip while the BACK slot pre-loads and pre-seeks the *upcoming* clip, so a cut
  is an instant slot swap of already-decoded media, never a remount. A pure, unit-tested
  `nextBuffers` reducer decides which slot is front and what each must (re)load
  (swap-on-arrival vs. cold-load-on-scrub); the master clock rides the front slot and
  falls to the wall clock during any load bridge. Still images / empty timelines mount
  no `<video>` at all. Presentation-only; the 60 fps memo and clock-correction logic
  are preserved.
- **Preview and export now mix all audio, not just one source (audio-bus root fix).**
  The program monitor rode a single `<video>` element, so only *footage* audio played
  and audio-only tracks (music/VO/SFX — e.g. a `Rise_Up.mp3` music layer) were silent
  in preview. It now renders a hidden `PreviewAudioMixer`: one `<audio>` per audio-only
  clip active at the playhead (the pure `audibleAudioClipsAt` projection), seeked to the
  right source offset, volume from the clip's `audio_gain`/mute, honoring `track.muted`,
  played/paused with the shared transport. The monitor's `<video>` now also honors its
  track's mute + clip gain for footage audio. On the render side, the compiler used to
  **overwrite** the composited footage audio with `with_audio(CompositeAudioClip(...))`
  built from only audio-only clips — silently dropping footage audio whenever a music
  track existed. Footage audio (and any `adjust_audio` gain on a video clip) now flows
  through the **same master bus** as audio-only clips and mixes correctly; a muted
  picture track drops its footage audio. Regression-tested TS (selector + mixer) and
  Python (footage+music mix, muted-track drop). Preview volume stays an approximate live
  monitor; the Python engine remains the truth for the final mix (fades/duck/normalize).

### Added
- **AI orchestration clarity, full tool coverage & model picker (Phase 11 follow-up).**
  Three things that make running the agent legible and capable:
  1. **Real, specific progress.** The agent stream no longer shows a hardcoded
     "Step N: analyzing the timeline" with a generic "Agent progress" bar. Reasoning
     summaries, the plan checklist, the single progress bar, tool titles, and
     timeline-action cards are now **derived from the actual tool calls, their
     arguments, and resolved clip/track/asset names** — e.g. "Trimming Intro.mp4",
     "Mute Audio 1", "Reading the timeline" — via a new pure `projectNames` resolver
     and an extended `describeOperation`/`describeToolCall` (`packages/ai-sdk`; 100%
     covered; raw chain-of-thought is still never exposed). `emit.progress` gained an
     optional stable `key` so one bar updates in place instead of stacking.
  2. **Full tool coverage — `set_track_flags`.** The AI can now mute/lock/hide a track,
     matching the UI. Registered in the TS tool registry **and** mirrored end-to-end in
     the Python engine (Pydantic args + handler + a `SetTrackFlags` operation with
     apply/invert + validator support), so parity stays green and the op is reversible.
     Exposed automatically over MCP. (No schema change — `Track` already carries the
     flags since v4.)
  3. **Provider/model + API keys configured in Settings → AI.** The provider, model,
     and API keys now live in one place — a new **Settings → AI** panel — instead of a
     sidebar-header picker and environment variables. Enter each provider's API key and
     model there; keys persist to a plaintext `ai-config.json` in the app data dir on
     desktop (environment variables remain a fallback) and to `localStorage` in the
     browser. **Keys are write-only over the bridge** — the renderer sets them but never
     reads them back; `ai:providers`/`ai:config-get` return only names/labels/models and
     a `ready` flag. The sidebar header now shows a compact, read-only **active-model
     badge** that opens Settings → AI when clicked. The choice still drives the streaming
     IPC path via a validated optional `provider` on `AiStreamRequest`. Also refreshed
     the sidebar **empty state** into a Cursor-style intro with example starter prompts.
     No project-schema change; edits still flow only through the validated
     `validate→apply→record` patch path.
- **Full-height AI/inspector rail.** The right AI rail now runs the entire editor
  height alongside the timeline (a sibling of the left+center main column) instead of
  being confined to the top region above the timeline dock. The timeline dock spans the
  main column's width; the rail width stays user-resizable and persisted. Gives the AI
  conversation and inspector far more vertical room on tall edits.
- **AI sidebar performance, a11y, E2E & docs (Phase 11 M9 — completes the sub-plan).**
  Committed the reducer perf-budget test (20k deltas fold in one pass), added sidebar
  a11y assertions (landmark region, mode `tablist`, `aria-live` stream, accessible
  control names), rewrote the offline Playwright flow for the streaming sidebar
  (Edit/Chat modes → streamed diff → Accept → global Undo; reject; chat text) with new
  visual baselines (idle + streamed diff), and added the user guide
  [`docs/guides/ai-sidebar.md`](docs/guides/ai-sidebar.md). Removed the retired
  single-shot `AiPanel` and its legacy styles.
- **Composer power features & context panel (Phase 11 M8).** The AI composer became a
  workspace input: a **slash-command palette** (FramePilot task commands — `/create-short`,
  `/remove-silence`, `/add-captions`, …, filtered as you type), **quick actions** (Improve
  Edit, Create B-roll, Fix Audio, Generate Titles, Make Viral, Trim Silence, Animate
  Captions — one tap pre-fills a prompt), **attachment chips** with a paste handler
  (pasted image/file → chip), and a removable **included-context panel** that shows the
  context the orchestrator's `context-builder` genuinely receives (Current Timeline /
  Project / Transcript / Open Assets — accurate, not decorative; the panel never claims
  context the AI doesn't get). **Voice/mic is intentionally absent (Approval A5).** 13
  tests (slash filtering, quick-action prefill, context derivation, chip lifecycle, paste).
- **Conversation history & global search (Phase 11 M7).** A History drawer (toggled from
  the sidebar header) lists conversations grouped **Today / Yesterday / Previous 7 / 30 /
  Older**, each row with title, model, agent badge, unread dot, pinned state and hover
  actions: **Rename (inline) · Duplicate · Delete · Pin · Favorite · Export (Markdown)**.
  A single input does **instant global search** across titles, message text, tool output,
  timeline-edit summaries, and file names (`searchConversations` — in-house substring
  index per Approval A6), collapsing the grouped view to flat hits with a highlighted
  snippet. Export serializes a conversation to a Markdown transcript or its exact JSON
  record (round-trippable). 14 tests (search/export helpers, store duplicate, drawer
  interactions).
- **Diff review, batch accept & interruptibility (Phase 11 M6).** Diff cards gained
  **Accept / Reject / Jump to timeline**. Accept commits through `useEditor.applyPatch`
  (validate→apply→record) so **global Undo reverts it**; Reject records the
  `recordRejected` learning signal. Decisions are owned by the sidebar per node id, so a
  **batch "Apply all"** (`applyDiffsInOrder` — transactional, **stops at the first invalid
  edit**, never half-applies) and single accepts stay consistent. Live progress bars drive
  off `ProgressEvent`; interruptibility ships **Stop** (abort) + **Retry** (re-runs the
  last turn) and the composer never locks. **Honestly gated (not faked):** **Preview**
  (renders via the engine — not yet wired to this surface; render-vs-preview rule) and
  **Resume** (the streaming engine doesn't checkpoint a partial agent run yet — Retry
  re-runs instead). 17 tests.
- **Tool cards, reference chips & timeline-action cards (Phase 11 M5).** Every tool in
  the canonical `TOOL_REGISTRY` now maps to an icon + label (`toolMeta.ts`, exhaustively
  tested so a new tool can't render generically), and an `available:false` tool renders
  **visibly gated ("Coming soon")** instead of faking capability. Tool cards expand to
  show input · summary · result · affected **clips/tracks/files** (as clickable chips) ·
  logs · warnings. **Reference chips** dispatch an `onReveal` intent — wired in the editor
  to select the referenced clip. Diff cards now list **per-operation action cards**
  ("Deleted range", "Trimmed clip", …) derived from the patch ops via `describeOperation`,
  each with its own reference chips. Tests: registry-mapping exhaustiveness, chip-click →
  reveal, gated-tool rendering, action-card derivation.
- **Streaming AI sidebar — the visible product (Phase 11 M4).** The right-rail
  single-shot `AiPanel` is replaced by **`AiSidebar`** (`components/ai/`): a fixed header
  (Agent/Chat/Edit segmented control + run-status pill + New Chat), a scrollable
  **conversation/activity area**, and a docked composer. The view is a pure function of
  the active conversation's event log (`reduceEvents`) — streaming just appends events and
  each row updates **in place by id**. One renderer per event type with a distinct
  treatment (`UserMessage`, `AssistantMessage` with **progressive markdown** via
  `react-markdown` [MIT, license-scanned], collapsible `Reasoning`, `PlanChecklist`,
  `ToolCard`, `TimelineActionCard` with clickable reference chips, `DiffCard`,
  `ProgressBar`, `Notice`). **Status colors map to the existing semantic tokens** (ADR
  0028 — no invented colors); auto-scroll with a **Jump to Latest** affordance;
  reduced-motion-gated caret/spinner animations; ARIA roles + `aria-live` on the stream.
  Long conversations virtualize (`@tanstack/react-virtual`, already a dep — the 20k-event
  budget lands in M9); short ones render plainly. Wired to the M3 `AiSession` transport
  and the M2 conversation store. Only honest affordances ship (History/Search/Settings
  arrive in M7/M8 — no dead buttons). 16 renderer + shell tests.
- **Streaming AI transport — `AiSession` + IPC push channel (Phase 11 M3).** One
  `AiSession` interface (`apps/web-editor/src/editor/ai.ts`) is now the only thing the
  sidebar depends on: `run(mode, input)` yields `AiEvent`s + `abort()`. In the browser it
  streams the M1 orchestrator directly; on desktop it drives a new **requestId-scoped IPC
  push channel** (`framepilot:ai:stream-start` invoke, `…stream-event` main→renderer push,
  `…stream-abort` send) so the upstream fetch runs in the main process (no sandbox). The
  abort signal threads all the way to the provider's `stream()` (→ the fetch reader), so
  cancelling actually stops the network call and no event is forwarded after; the renderer
  filters by `requestId` so runs never cross. Only `AiEvent`s cross the bridge — the API
  key stays in main. The main-process core (`electron/ai/ai-stream.ts`) is unit-tested
  with the offline mock; the renderer queue is tested through a fake bridge (ordering,
  buffered race, foreign-id filtering, error, abort). Channels single-sourced in
  `@framepilot/shared-types`. **Security-reviewed:** run ids are `randomUUID()` and abort
  is scoped to the owning sender (no cross-renderer cancellation), runs are aborted on
  `webContents` destroy and bounded by a timeout, the renderer request is validated, and
  the abort signal threads into the provider `fetch` itself. No UI yet — the shell is M4.
- **Conversation store + persistence (Phase 11 M2).** The AI sidebar now has a
  persistent, append-only conversation store — **separate from `project.fp.json`**. New
  pure helpers (`conversation.ts`: create/append/`deriveTitle`/`groupByDate`/`markRead`)
  + an in-memory store (`conversationStore.ts`) + a `useConversations` React adapter with
  **debounced autosave** and `hydrate`-on-open. Persistence sits behind one
  `ConversationPersistence` interface with three interchangeable adapters reading/writing
  the **same JSON shape** (Approval A1): `Desktop` (canonical, JSON file per conversation
  via new sandboxed `conversations:list/load/save/delete` IPC channels — id is
  traversal-guarded in the main process), `IndexedDb` (browser/dev, for 20k-event logs),
  and `Memory` (tests/fallback). Per-conversation UI state (scroll/draft/collapsed tools/
  attachments/context) persists so a reload restores where you were. 52 new tests
  (web-editor ai + desktop store + shared-types contract); the 20k-event round-trip is
  asserted. Nothing yet renders it — the sidebar shell is M4.
- **Streaming AI engine (Phase 11 M1, `packages/ai-sdk`).** The SDK now *emits events*
  instead of only returning final values. New `events.ts` defines the append-only
  `AiEvent` union (user/assistant-delta/assistant/reasoning/plan/tool-call/tool-result/
  timeline-action/diff/progress/reference/notice/error/status) plus a pure
  `reduceEvents()` reducer that folds the log into a render-ready view, merging streamed
  deltas into their parent message and tool results into their tool call **in place by
  id**. `AiProvider` gains an optional `stream()` (`ProviderChunk` = text-delta | tool-call
  | done); the deterministic `MockProvider.stream()` is the offline test backbone, and the
  Anthropic + NVIDIA providers parse their SSE wire formats (exercised against captured
  fixtures, no network) through a minimal `FetchLike` `body` seam. The orchestrator gains
  `streamChat`/`streamPlan`/`streamEdit`/`streamAgent` that yield `AiEvent`s and honor an
  `AbortSignal` — `streamEdit` still ends in a validated `DiffEvent` and `streamAgent`
  streams live plan/reasoning/tool/progress/action events with a terminal combined diff,
  emitting a `cancelled` status + valid partial on abort. The validated tool→patch path is
  unchanged; nothing auto-applies. 100% coverage; no UI yet.
- **Streaming AI sidebar — architecture locked (Phase 11 M0, ADR 0033).** Recorded the
  decision to upgrade the single-shot right-rail `AiPanel` into a streaming, persistent,
  interruptible sidebar where **everything the AI does becomes a typed, append-only
  `AiEvent`** and the UI is a pure function of an ordered event log. ADR 0033 locks the
  event model, the `AiSession` transport facade, JSON-file conversation persistence
  (separate from `project.fp.json`), the streaming-IPC approach, and the minimal
  `FetchLike` SSE seam (optional `body` stream) — with the §9 approvals resolved (voice
  dropped, fuzzy-search optional). No production code yet; M1 builds the streaming engine.
- **Interactive on-cut transitions (Timeline Revamp M3).** Transitions now live ON the cut:
  a draggable **transition pill** straddles the junction between two adjacent clips (centred
  on the cut, width = duration), selectable by click/Enter and **resizable by dragging either
  edge** — the resize commits as one reversible patch and is **clamped to the shorter
  neighbour**, so a drag can never produce a transition the engine would reject. Empty
  butt-joined cuts show a hover affordance that **adds a default cross-dissolve on
  double-click or on a drop** from the transitions browser (whose tiles are now draggable onto
  a cut). The Inspector gained a **Transition** section to swap the kind, set the duration, or
  remove the transition. A disabled **Beat-synced** tile is shown with "Coming soon — requires
  beat detection" (never silently absent or faked). Under the hood, the patch validator's
  **`transition_overlap`** check (TS + Python parity) and the now-**idempotent
  `add_transition`** op (replace-in-place, never stacking) keep every resize/swap correct and
  reversible. No schema change, no new dependency; the 60fps playhead invariant is preserved.
- **Multi-select, marquee & edit modes on the timeline (Timeline Revamp M2).** The timeline
  now selects like a pro NLE: Shift-click extends, Cmd/Ctrl-click toggles, and a **marquee**
  rubber-band selects every clip it covers; **delete and drag-move act on the whole
  selection as one reversible patch** (one undo reverts the batch). An **Insert/Overwrite**
  mode (Insert pushes downstream clips right) and a **Ripple** toggle (delete closes the gap;
  Shift inverts) live in the timeline tools and persist across sessions. Track lanes gained
  **height-resize, collapse/expand, and audio solo**, a **minimap** overview strip, and
  **playhead-follow** auto-scroll during playback; the lane list is **virtualized** for large
  projects. All of M2 is presentation/session-state only — no schema/engine change, no new
  dependency, and the 60fps playhead invariant is preserved (solo is a derived preview-mute,
  not a schema flag; per-track view state lives in localStorage, never in the project file).
- **Real video thumbnail previews on the timeline (Timeline Revamp M1).** Importing media
  on the desktop now derives **waveform peaks + thumbnail frames** through the engine and
  stores them on the asset, so video clips show real frames (and audio shows real peaks)
  instead of a skeleton. The engine `/asset-media` route generates thumbnails into a
  sandboxed `.framepilot-derived/` cache (idempotent per source); a new sandboxed
  `importAsset` desktop IPC channel carries the derived media to the renderer, which serves
  frames through the existing `fp-media://` scheme. Security-reviewed (every path hop is
  sandboxed and the media scheme re-validates containment at read time); the upstream
  sandbox-error body is never forwarded to the renderer. No project-schema change
  (`Asset.media.thumbnailPaths` already existed); no new dependency. Browser builds keep the
  skeleton (derivation is desktop-only — render-vs-preview rule).
- **Clip anatomy v2 — CapCut-style clip cards (Timeline Revamp M1).** Clips now read at a
  glance like a premium NLE. Video clips show a **filmstrip picture layer** filling the body
  plus a **waveform band** along the bottom; image clips show the picture layer; audio clips
  keep the full-height waveform. A top **header strip** carries the title (ellipsized) +
  duration + a `⋯` actions control (opens the existing clip menu), and **width-adaptive
  density** degrades gracefully — sliver clips collapse to a bare colored block, narrow clips
  show the title only, then duration, then the `⋯` button as width allows, so labels never
  overflow. The picture layer draws from `Asset.media.thumbnailPaths` when present and falls
  back to a **skeleton** until the desktop media-import path populates thumbnails (no
  browser-side media derivation — render-vs-preview rule). Presentation-only: new pure
  `clipFilmstripFrames` + `clipHeaderDensity` selectors, a `ClipFilmstrip` component, and a
  `variant="band"` mode on `ClipWaveform`; no schema/engine/patch change, no new dependency,
  no new mutation path, and the 60fps playhead-tick memo is preserved. Spec + remaining
  milestones in `plan/TIMELINE-REVAMP.md`.
- **Type-agnostic timeline layers — Phase 2 complete (ADR 0032).** The timeline is now
  a CapCut-style stack of generic layers: **any clip kind lives on any layer**, and a
  clip's behaviour comes from its *content* (derived `clipKind` — video/audio/image by
  asset, text/caption by synthetic id), never from a layer's type. **Adding a different
  kind, or a clip that would overlap, spawns a new layer on top** (auto-layering);
  **index 0 is the visual front** and the render composites front→back to match. Ships
  end-to-end across all milestones: reversible `add_layer` / `remove_layer` / `move_layer`
  operations (lossless inverses) with an **"Add layer"** tool and per-layer z-order
  chevrons; preview and the MoviePy compiler both route by clip kind (stills now render via
  `ImageClip`); the validator (TS + Python) no longer constrains text/captions to a layer
  type; drag-drop and "add to timeline" use the shared auto-layering path; each layer's
  header icon/label/colour and each clip's colour derive from content (new image colour);
  and the AI context now describes layers by z-order + content kind. No schema-shape change
  (`Track.type` is an advisory role only; `SCHEMA_VERSION` stays 4). Progress and design in
  `plan/PHASE2-type-agnostic-layers.md` / `docs/adr/0032-type-agnostic-layers.md`.
- **Functional per-track lock / hide / mute controls (schema v4, ADR 0031).** The
  left-rail track controls are now live, CapCut-style toggles backed by three new
  optional `Track` flags. **Lock** blocks move/trim/split/drop on a lane (selection
  still works); **hide** drops a visual track's picture from the preview *and* the
  render; **mute** silences an audio track in the render. Each toggle is one
  reversible `set_track_flags` patch; "off" is stored as absent so undo is exact and
  files stay lean. Schema bumps to **v4** with an additive `v3 → v4` migration (older
  projects open unchanged); Zod + Pydantic + the JSON Schema contract stay in sync.
- **Cmd/Ctrl + scroll to zoom the timeline.** Holding the modifier while scrolling
  zooms in/out **around the cursor** (the time under the pointer stays fixed),
  alongside the existing zoom-to-fit.
- **Grabbable playhead with a live time bubble (ADR 0031).** The playhead gains a
  draggable head — scrub by dragging it like the ruler — with a time readout, over a
  crisper full-height line.
- **Live project-file sync — external edits appear instantly (ADR 0030).** When the
  open `project.fp.json` is edited from outside the renderer — most importantly by
  an AI agent driving the MCP server — the desktop app now reflects it **live**, no
  re-open required. The main process watches the open file's directory (robust
  across atomic-rename saves), suppresses the app's own writes by canonical-content
  dedup, validates the on-disk document, and pushes it to the renderer over a new
  `framepilot:project:changed` IPC channel + `onProjectChanged` bridge method. The
  editor auto-reloads from disk (the file is the source of truth). New tested
  `ProjectFileWatcher` (dedup + debounce); no schema change.

### Fixed
- **Smoother timeline playback with many layers/clips.** The timeline's track lanes
  (every clip, waveform, badge and keyframe) are now memoised and no longer rebuilt
  on each playhead tick — during playback the playhead advances ~60×/s, and previously
  that re-rendered the entire clip tree every frame, which janked on projects with
  many layers/clips. The lanes are now reused untouched while only the playhead moves;
  gesture handlers were made referentially stable (and read the playhead via a ref) so
  the memo holds across frames. Drag/trim/split/drop/selection behaviour is unchanged.
- **Reduced preview flicker at clip boundaries.** The program monitor now pre-loads the
  *next* picture clip's media in a hidden, muted, clock-independent `<video>`, so when
  playback cuts to a clip on a different source the element swaps to already-buffered
  media instead of stalling on a cold fetch/decode at the boundary (the stall is what
  read as a flicker). Same-source cuts already played without a reload and are
  unaffected. The master playback clock is deliberately untouched. *Note:* this targets
  the load-stall; a fully flash-free cross-source swap (double-buffered `<video>` with
  clock role-swap) remains a follow-up that needs in-app verification.
- **Export/render no longer fails with "schemaVersion 4, but this engine supports up
  to 3".** The schema v4 work bumped the TS `SCHEMA_VERSION` and added the Track
  `locked`/`hidden`/`muted` flags to the Pydantic models, but the Python engine's
  `SCHEMA_VERSION` constant was left at 3 — so the render engine rejected *every*
  freshly-saved project (the TS serializer stamps v4) on export, even brand-new ones.
  The engine constant now equals the TS one (4), and a new cross-language parity test
  (`test_schema_version_matches_ts`) reads the TS `SCHEMA_VERSION` straight from source
  and pins the two together so this specific desync can never silently recur — the
  field-name parity tests did not catch it because the v4 fields *were* mirrored.
- **Image clips no longer freeze playback (ADR 0031).** A still image placed on the
  timeline is now shown in the preview as an `<img>` rather than a `<video>`; the
  playhead advances on the wall clock and plays cleanly through the image's full
  duration instead of sticking when it reaches the still.
- **Drag-drop now places a clip at the cursor.** Dropping a bin asset on the timeline
  lands it at the dropped position (lane-relative cursor + snap), not at a stale
  offset; an incompatible drop routes to the asset's natural lane.

### Changed
- **Premiere-style editor layout — full-width timeline dock.** The editor moved from a
  three-column grid (timeline nested in the center column) to a top region (assets rail ·
  program monitor · inspector/AI rail) over a **full-width timeline dock** spanning the
  entire bottom of the window, so the ruler and lanes get the whole width. A full-width
  horizontal splitter resizes the dock; its height now persists across reloads
  (`framepilot.timelineDock.height`), mirroring the rail-width persistence.
- **Cursor-class AI sidebar restyle (Phase 11).** The sidebar was reskinned to match
  Cursor: user turns are quiet full-width cards (no accent-filled bubbles), assistant
  text flows flush/borderless (no per-message avatar), the mode control is a subtle
  raised-segment control (accent reserved for the primary action), tool/diff cards and
  JSON blocks flattened to hairline surfaces with the mono token, and the composer is a
  single rounded well that lights its border on focus. CSS-only — all component
  behaviour and test hooks unchanged.
- **Cursor/Linear design-token retune (amends ADR 0028).** The `:root` palette moved to
  a cooler, flatter near-black surface ramp (`--bg-app` `#161618`, `--bg-panel` `#19191c`,
  …) and a Cursor-blue accent (`--accent` `#3d7eff`), with crisper semantic colours and
  new typography tokens (`--font-mono`, `--font-size-xs..xl`, `--leading-*`). Only token
  *values* changed — names are untouched, so the whole app restyled from one edit.
- **CapCut-style audio waveform.** Audio clips render a solid, mirrored waveform body
  (filled polygon) instead of a thin outline.
- **Virtualized media bin for large libraries (ADR 0030).** The media bin now
  flattens its folder tree and windows it with `@tanstack/react-virtual`, mounting
  only the rows in view, so dozens of clips/images stay smooth. Asset tiles are
  memoized and client-side video-thumbnail capture is concurrency-gated (max 4) so
  a fast scroll no longer spawns dozens of `<video>` decodes at once. Drag-drop,
  foldering, inline rename, and every `aria` hook are unchanged.
- **UI revamp: panel-by-panel rebuilds (presentation-only, ADR 0029).** Building on
  the 0028 token system, every left/right panel was rebuilt to its target pattern
  (not recolored), with no change to any hard-protected flow (render/export, AI
  calls + JSON contract, timeline data model, `.fp.json` persistence, undo/redo,
  shortcuts) and every `data-testid`/`aria` hook preserved. New **in-house
  primitives** (no new deps): a token-styled `Tooltip` (shortcut keycap, works on
  disabled controls) applied to every icon-only action app-wide, and a
  keyboard-operable `Select` listbox (icons + active check) replacing bare
  `<select>`s. **Media bin:** Import/New-folder are icon buttons; the new-folder
  flow inserts an inline-edit **folder tile** (filled `FolderGlyph`, not a bottom
  input); media tiles show a **real client-side thumbnail** (captured video frame /
  image) with a glyph fallback. **Effects:** a CapCut-style category-tabbed,
  searchable **preview-tile browser** with applied-state markers. **Overlays:** type
  selector, template gallery, 9-point position picker with live preview, editable
  timing, and an existing-overlays list (seek/edit/delete). **Captions:** visual
  template gallery, keyword chips, style controls, and a timeline-synced caption-clip
  list. **AI:** a Cursor-style composer (stream above, prompt docked at the bottom)
  with a refined mode segmented control (icons + ⌘I hint + active check) and a model/
  preset selector. **Inspector:** Select primitives + reset-to-default scrub fields +
  truncated clip name. **Transcript:** a search field. **Timeline:** the orphan
  scissors/zoom row folded into the corner; per-track header controls added as
  disabled stubs (schema wiring deferred). Documented in `PROGRESS.md`,
  `DESIGN_SYSTEM.md`, `UI_AUDIT.md`, and ADR 0029.
- **Notion-style dark design system (presentation-only, ADR 0028).** A calm, layered
  redesign of the web editor's look — no behavior, logic, IPC, schema, render/AI pipeline,
  or keyboard binding changed. The `:root` token system was retuned to a Notion-grade
  palette (warm `#191919` surfaces, a single restrained `#2383e2` accent, text hierarchy by
  opacity, low-opacity-white hairline borders, muted semantic + per-media-type `--clip-*`
  tokens, conventional red playhead), with the existing token names aliased so the change
  cascaded through every styled surface at once; all previously hardcoded colors are now
  tokens. Clips render as flat muted fills with brighter type-coloured borders (no
  gradients), selection is an accent **outline + glow** rather than a fill, the topbar logo
  drops its gradient, and the save indicator becomes a quiet dot + label (with a spinner
  while saving). The `Button` primitive's `primary` / `secondary` / `ghost` variants are now
  actually styled (full hover / active / focus-visible / disabled coverage). The duplicate
  "Playhead" scrubber row is hidden from the visible chrome (kept screen-reader/keyboard/test
  accessible) so there is one authoritative `current / total` timecode and scrubbing happens
  on the ruler. **All emoji used as icons were replaced with `lucide-react`** (media-bin
  asset kinds + folder/add/rename/delete/remove controls, the AI self-check badges, and the
  topbar brand mark), so the UI now uses one consistent icon family with no emoji. The
  program monitor's empty state is now a designed icon + label. New `UI_AUDIT.md` and
  `DESIGN_SYSTEM.md` document the audit and tokens.
  - **Segmented controls no longer use a solid accent block.** The shared `.segmented`
    primitive (Settings) and the AI mode selector (Chat / Plan / Edit / Agent) now show
    the active segment as a subtle raised surface (`--bg-elevated` + `--shadow-sm`), per
    the design spec, pulling back accent overuse. AI mode buttons gained hover and
    focus-visible states.
  - **`Button` primitive extended (additive, no API break):** new `danger` and `icon`
    variants, `sm`/`md` sizes, and a width-preserving `loading` state (spinner + `disabled`
    + `aria-busy`, respects reduced-motion). The AI panel's primary action is now full-width
    and drives its spinner from this loading state.
  - **Inspector sections are now collapsible** (§5.6). Each panel (Transform & motion,
    Color, Effects, Mask, Audio) is a native `<details>` (default open) with a custom
    rotating disclosure chevron and hover/focus-visible affordances — purely presentational
    (no JS state, no handler change; content stays in the DOM and every `aria-label`/test
    hook is preserved).
  - **Transcript shows timestamped lines** (§5.6). Words are grouped into lines (reusing the
    existing caption line-grouping), each with a monospace `m:ss` seek timecode in a left
    gutter; the active line gets a quiet accent rail while the spoken word stays highlighted.
    Individual words remain click-to-seek. (A transcript search field is intentionally
    deferred — it is new behavior, not a paint-pass item.)
  - **AI panel loading + idle states** (§5.6/§5.7). The "Thinking…/Running…" busy state is
    now a shimmering **skeleton** (announced to screen readers via an sr-only status), and
    each mode shows a muted idle **hint** describing what it does before any request. Added a
    reusable `.skeleton` primitive (respects reduced-motion).
  - **Unified native form controls** (§5.7, "kill ad-hoc styles"). Replaced four divergent
    per-panel `<select>` rules with one token-driven baseline — custom disclosure chevron,
    surface well, hover + focus-visible ring, disabled state — so every dropdown (Inspector,
    AI preset, captions, export) matches. Checkboxes are tinted to the single accent via
    `accent-color` with a focus ring, and Firefox gets slim themed scrollbars
    (`scrollbar-width`/`scrollbar-color`) to match the existing webkit treatment.
  - **Removed stale hardcoded color fallbacks** (§7 "zero hardcoded colors"). Swept the dead
    pre-Notion fallback values out of `var(--token, …)` references in `styles.css` (the old
    periwinkle `#5b6cff` accent, `#1c1c28`, `#0c0c12`, `#b3261e`) — the `:root` tokens are
    always defined, so these were dead but would have rendered the wrong color if ever hit.
    The design tokens are now the single source of truth; the only literal colors left are
    the inline SVG chevron icon asset and data-driven caption-template previews.
  - **Text-input baseline** (§5.7 "no raw input left"). Added a zero-specificity `:where()`
    fallback for `text`/`number`/`search` inputs (token well, muted placeholder,
    focus-visible accent ring) so any unclassed input (e.g. the New Project name field) is
    themed; every existing component input rule overrides it untouched.
  - **Clean clip names on the timeline** (§6 — the raw `clip__…` label defect). Timeline
    clips now display the source media's clean basename (e.g. `intro.mp4`) with the full name
    in a tooltip, instead of the raw clip id. Added a pure, unit-tested `assetDisplayName`
    selector; ids remain the canonical handle for selection/drag/patch (presentation only).
  - **Track headers de-boxed** (§5.5/§6 — bordered V·A·C badge defect). The filled letter
    badge is replaced with a subtle per-type **Lucide glyph** (`Film`/`Type`/`Captions`/
    `AudioLines`, colored by track type), and the header is now a hairline divider instead of
    a full bordered box.
  - **Clean media-bin names** (§5.2). Asset cards now show the clean file basename (via the
    shared `assetDisplayName`) with the full name in a tooltip, matching the timeline clips;
    the `asset …` id remains the drag/aria handle.

### Added
- **MCP server edits the project you have open in the app, in the right folder (ADR 0027).**
  Two fixes so an external AI agent operates on the *right* project: (1) the server's
  projects-folder sandbox now **defaults to `~/Documents/FramePilot Projects`** — the same
  folder the desktop app saves into — instead of requiring `FRAMEPILOT_PROJECTS_ROOT` (it
  used to throw when unset; the env var is now an optional override, and a shared resolver
  keeps the app and server in lock-step). (2) The app publishes which project the GUI has
  open via a tiny `.framepilot-active.json` pointer in the projects folder, so
  `open_project` **with no path** — and any tool when nothing is open yet — **auto-targets
  the project currently open in the app**. The recorded path is sandbox-checked like any
  other open (a project opened from outside the projects folder is reported but rejected,
  never reached). See [ADR 0027](docs/adr/0027-mcp-active-project-pointer.md).
- **Media-bin asset folders + AI asset management (schema v3, ADR 0026).** The media bin
  now supports nested, Finder/Explorer-style **folders**: create / rename / delete,
  drag an asset (or a folder) between folders, an empty-folder state, and OS-like motion
  (expand/collapse, drop-in, drag-over lift) that degrades under
  `prefers-reduced-motion`. Folder names are edited with an **inline text field**
  (create and rename), and files can be imported by **dragging them from the OS** onto the
  bin or straight into a folder — both the picker and drag-drop paths run through the same
  undoable `add_asset` patch. Foldering is organizational only — it never touches a clip or
  a render. Two new AI/MCP tools back this: **`add_asset`** (add a media asset to the
  project — the path AI-generated media takes when an MCP model produces a file) and
  **`manage_assets`** (organize the bin into folders, via an explicit semantic plan or a
  deterministic `strategy:"by-kind"`). Both are reversible, validated patches; an agent
  run can now *"manage my assets and edit the video"* end to end — fold the bin, place
  clips, and edit — in one reviewable, undoable patch. The patch engine was generalized
  to **project scope** (asset/folder ops alongside timeline ops in one history) and the
  `add_asset` path is sandbox-checked over MCP. See
  [ADR 0026](docs/adr/0026-project-scoped-operations-and-asset-folders.md).

### Fixed
- **MCP host returns spec-compliant `404` for unknown sessions, so clients re-list tools
  after a restart.** The Streamable HTTP router previously answered a POST carrying an
  unknown/expired `mcp-session-id` (e.g. the host restarted and wiped its in-memory session
  map while Claude Code kept its cached id) with `400 "No valid session"`. A spec-compliant
  client treats `400` as a hard error and stops listing tools until it is itself restarted;
  it re-initializes only on `404`. The router now distinguishes *session id present but
  unknown* (→ **404**, triggering transparent re-init) from *no session id and not an
  initialize* (→ 400). A bare `GET`/`curl` with no handshake still correctly reports an
  expired session. Added an integration test booting a real loopback listener to lock the
  404/400/200 contract. (ADR 0015/0019.)

### Changed
- **`project.fp.json` schema v3 — media-bin folders (Phase 8).** The Zod source of truth
  bumps `SCHEMA_VERSION` 2 → 3: `Project` gains a `folders` tree
  (`{ id, name, parentId }`) and `Asset` gains an optional `folderId`. Purely additive —
  a v2 project has no folders and its assets sit at the bin root — so the v2→v3 migration
  only stamps the envelope version. Mirrored in the Python Pydantic models and the
  cross-language `project.schema.json` (drift + parity tests updated).

### Security
- **`add_asset` media-path containment (ADR 0026).** The MCP editing session resolves an
  agent-supplied `add_asset` path through the projects sandbox (`resolveWithin`) before it
  is persisted into the project file, rejecting any path that escapes containment — the
  only untrusted, filesystem-bound field a mutating tool can introduce.
- **Phase 8 — TS path-sandbox unification, Electron IPC sandboxing & renderer CSP
  (findings 1.1/1.4 CRITICAL, 3.2 HIGH).** The TS `resolveWithin`/`PathTraversalError`
  sandbox is now a single source in `@framepilot/shared-types/safety` (node-only
  subpath; mirrors the engine's `resolve_within`), re-exported by the MCP server — no
  more two divergent copies (1.4). The Electron IPC handlers (`projectOpen`/
  `projectSave`/`projectReveal`/`renderExport`), which previously accepted arbitrary
  renderer-supplied paths, now resolve every path through the projects sandbox via a
  tested `sandboxProjectPath` helper before any disk access (1.1). The renderer now
  gets a strict Content-Security-Policy on every response, and clip media is served
  through a privileged `fp-media://` scheme whose handler resolves each request through
  the sandbox before streaming — replacing raw `file://` (3.2). No new dependency, no
  schema or IPC-contract change. A user-chosen save location *outside* the projects
  folder via a main-process native dialog is a documented follow-up. See
  [ADR 0025](docs/adr/0025-path-sandbox-unification-and-renderer-csp.md) and the
  [security-hardening runbook](docs/runbooks/security-hardening.md) audit record.
- **Phase 8 — sidecar path-sandbox containment (CRITICAL, finding 1.2).** Every Python
  FastAPI sidecar route that accepts a caller-supplied filesystem path (`/render`,
  `/render/preview`, `/inspect-media`, `/validate-render`) now resolves it through
  `resolve_within(projects_root, …)` before any disk access, returning HTTP 400 on a
  traversal/escape attempt. Previously these routes used the raw path verbatim, so a
  local process could probe arbitrary files (e.g. `/etc/passwd`) or render from anywhere
  on disk despite `Settings.projects_root` existing for this purpose. When
  `FRAMEPILOT_PROJECTS_ROOT` is unset the prior un-contained behaviour is preserved for
  backward-compat but a warning is logged; the packaged shell always sets it, so
  containment is strict in production. See
  [security-hardening runbook](docs/runbooks/security-hardening.md) incident note.

### Changed
- **`project.fp.json` schema v2 — engine-derived `Asset.media` (Phase 8).** The Zod
  source of truth bumps `SCHEMA_VERSION` 1 → 2 and adds an optional, read-only
  `AssetMedia` sub-object on `Asset` (`proxyPath?`, `peaks?`, `peaksPerSecond?`,
  `thumbnailPaths?`) so the timeline can draw real waveforms/thumbnails from
  engine-derived media instead of skeletons (the renderer never computes media —
  render-vs-preview). Populated by the desktop import path. The change is purely
  additive — a v1 asset without `media` stays valid — but a v1 → v2 migration is still
  registered (an identity transform that stamps the new envelope version), per the
  project rule "no schema change without a migration". The committed JSON Schema was
  regenerated and the Python Pydantic mirror (`AssetMedia` + `Asset.media`) + parity
  test updated. See
  [ADR 0024](docs/adr/0024-asset-media-schema-v2.md).
- **Phase 8 hardening — single-source IPC contract (`@framepilot/shared-types`).**
  The desktop↔renderer IPC request/response shapes (sidecar status, recent projects,
  open/save/reveal/export results, AI request + result types, and the
  `FramePilotBridge` interface) now live once in
  `packages/shared-types/src/ipc.ts` and are consumed by both apps. The renderer's
  hand-maintained copy in `apps/web-editor/src/editor/bridge.ts` is deleted, and the
  desktop `ipc/contract.ts` re-exports the shapes (keeping the channel-name registry
  local), so its importers and the preload are unchanged. A drift between the two apps
  is now a **compile error** rather than a silent risk. No behavior, schema, or
  runtime-dependency change. See
  [ADR 0023](docs/adr/0023-shared-ipc-contract.md).
- **MCP server transport: stdio → Streamable HTTP (`packages/mcp-server`).** The
  `framepilot-mcp` host now serves over the MCP Streamable HTTP transport on the
  loopback address `http://127.0.0.1:19789/mcp` (overridable with
  `FRAMEPILOT_MCP_HOST` / `FRAMEPILOT_MCP_PORT` / `FRAMEPILOT_MCP_PATH`) instead of
  stdio. Clients now **attach by URL** (`{ "type": "http", "url": "…/mcp" }`) and the
  server is a long-lived process started once, rather than spawned per client. Wired to
  Node's built-in `http` (no new dependency; the SDK's `@hono/node-server` is already
  transitive), bound loopback-only with DNS-rebinding protection (`allowedHosts`). All
  ADR-0015 invariants are unchanged. See
  [ADR 0019](docs/adr/0019-mcp-server-streamable-http-transport.md) and the
  [MCP server guide](docs/guides/mcp-server.md).

### Added
- **Browser E2E test suite + visual regression (Phase 8, PRD §16.1).** The Playwright
  `webServer` is enabled (Vite dev on the IPv4 loopback via `--host 127.0.0.1`;
  `reuseExistingServer` locally, fresh in CI) and the placeholder smoke `test.fixme` is
  replaced with real, deterministic, **offline** specs under `tests/e2e/specs/` that run
  against the in-browser web build — offline **mock** AI provider, no Electron, no Python
  engine, no network. Coverage of the browser-reachable critical flows: load/New project,
  transport (Space/J/K/L, Home/End), transcript view + Generate captions, the mock-AI
  propose→review-diff→apply→undo loop (plus reject and chat), and pointer-driven timeline
  gestures (select → split → drag-trim → drag-move → delete → undo/redo → ruler seek →
  zoom). Specs assert **real outcomes** (clip count, clip pixel geometry as a `secondsToPx`
  proxy for start/duration, the exact AI diff summary, caption-clip count, playhead
  readout) and that undo reverts each edit. A `@visual` screenshot-regression suite
  (`visual.spec.ts`) covers the timeline, captions, color, keyframe/transform, mask, and
  AI panels with `toHaveScreenshot()` under a pinned 1280x800 viewport and
  `reducedMotion: 'reduce'`. `pnpm test:e2e` runs the functional flows (20 tests, green)
  and excludes `@visual`; a dedicated `e2e-visual` CI job regenerates the Linux baselines
  (committed baselines are macOS-only — screenshots are platform-sensitive). Real
  export/render + output validation are desktop-only and documented out-of-scope for
  browser e2e (covered by the engine golden-media/validation tests). See
  [writing-tests guide](docs/guides/writing-tests.md#browser-e2e-suite-layout-testse2especs).
- **Onboarding docs, sample projects, and a v1.0.0 release checklist (Phase 8).**
  - **Onboarding guide** ([docs/guides/onboarding.md](docs/guides/onboarding.md)):
    a "from zero to first exported video" guide for both new contributors and new
    end-users — prerequisites (Node 20 + pnpm 9; Python **3.13** + uv, with the
    note that the system 3.14 is broken so engine commands run via `uv run`),
    install (`pnpm install` + `pnpm engine:sync`), a monorepo tour, the core
    mental model (every edit is a typed/validated/reversible patch; AI edits via
    registered tools only; render-vs-preview; auto-validated renders), a
    first-export walkthrough, and where to go next.
  - **Sample projects** (`examples/`): two schema-valid `*.fp.json` projects —
    `hello-world.fp.json` (minimal single-clip) and `product-demo-short.fp.json`
    (multi-track 9:16: graded + punch-in video, mixed music bed, caption + word
    transcript, title overlay) — plus an `examples/README.md` explaining each and
    how to open them.
  - **v1.0.0 release checklist**
    ([docs/guides/release-checklist-v1.md](docs/guides/release-checklist-v1.md)):
    a concrete, tickable gate covering all CI gates, 100% core-module coverage,
    security sign-off, signed + notarized desktop builds (Apple Developer ID +
    Windows cert as CI secrets), auto-update verification, CHANGELOG/version
    finalization, sample-project open, and docs review — linked from the
    [release runbook](docs/runbooks/release.md).
- **Phase 7 — full agent mode & the Critic (`packages/ai-sdk`, `apps/web-editor`).**
  See [ADR 0022](docs/adr/0022-phase7-agent-mode-and-critic.md).
  - **Agent mode (PRD §7.4):** `Orchestrator.agent()` runs a bounded multi-step
    tool-calling loop — the model plans, calls tools, and each turn's mutating calls
    become a validated, reversible patch applied to a working copy. The loop logs
    every action, stops on no-progress (invalid or repeated edits) or a step cap, and
    returns a reviewable `AgentRun`: the step log, a **combined** edit (one patch,
    diffed against the original), and a self-check report. The run is **not**
    auto-applied — the human approves it, and because it is one patch, a single Undo
    is a **one-click revert**.
  - **Critic / Review agent (PRD §8.6):** a pure, deterministic `critique()` runs the
    eight checks (request match, duration target, caption alignment, safe area, audio
    clipping, black frames, missing assets, export settings). Pixel/sample checks
    (black frames, audio clipping) consume the existing `validate_render` result when
    a preview render was run and report `skipped` otherwise — never a faked pass.
    `Orchestrator.review()` wraps it (no model call).
  - **Style presets:** named, deterministic styles (Clean SaaS demo, High-energy
    Reel, Talking-head explainer) seed project-memory preferences + export platform
    (no schema change) and pre-fill the agent goal.
  - **Web editor:** the AI panel's **Agent** mode is now live — a style-preset
    selector, **Run agent**, and an agent-run review (goal, self-check badges,
    collapsible step log, combined edit with **Apply all** / **Reject**) wired through
    the same validate→apply→record store. Agent runs locally via the offline mock
    provider; a real-provider IPC path is a Phase 8 follow-up.
  - **No schema change, no migration, no new dependency.** Built entirely on the
    existing tool registry, patch engine, `aiMemory` field, and render validator.
- **Phase 6 (2–3/3) — sound & transitions (`engine/python`, `apps/web-editor`,
  `apps/desktop`).** See [ADR 0021](docs/adr/0021-phase6-sound-and-transitions.md).
  - **Sound:** pure `audio/mixing.py` primitives (fade, peak-normalize, presence
    duck, gain) compose into one per-clip time-varying gain in the compiler. The
    `adjust_audio` op (TS + Python) gained optional fade in/out, mute, normalize, and
    duck-under-track (no new op, no schema change). A master-bus ffmpeg pass
    (`audio/filters.py`: de-noise `afftdn`, loudness presets via `loudnorm`, limiter
    `alimiter`) is threaded through `RenderOptions`, the sidecar `/render` route, the
    CLI (`--denoise`/`--loudness`/`--limiter`), the export IPC/bridge, and the Export
    dialog. The Inspector **Audio** panel sets it all as one reversible patch.
  - **Transitions:** `render/transitions.py` eases the incoming clip in over its
    duration — fade / cross-dissolve (opacity), push / zoom (geometry), blur. The
    compiler combines geometric mask × opacity × transition fade into one alpha mask
    and sets the composite `bg_color` so partial alpha blends. **Opacity now
    renders** (closing the Phase 5 deferral). EffectsPanel adds the Blur transition.
  - **Gated (no new dependency):** advanced sound (EQ, compression, buses, auto-SFX)
    and advanced transitions (beat detection, rhythm/motion-matched, whoosh-sync)
    stay deferred — they need a richer master spec or a new dep (e.g. `librosa`).
- **Phase 6 (1/3) — deterministic color grading (`engine/python`, `apps/web-editor`).**
  Color now renders: a pure `render/color.py` applies a parametric grade
  (exposure / contrast / saturation / temperature / tint / shadows / highlights) to
  each frame via MoviePy `image_transform`, and the compiler wires a clip's
  `color_grade` effect in before the resize/mask. `apply_color_grade` is now
  idempotent by effect id (replace-in-place, mirrored TS + Python) so a grade panel or
  re-applied preset never stacks compounding effects. The Inspector gains a **Color**
  panel (seven controls + Apply/Reset, one reversible patch), and the program monitor
  shows an **approximate** live CSS-filter preview with a **before/after compare**
  toggle (the exact result is the engine render). A pure `.cube` 3D-LUT parser +
  trilinear applier ship and are tested; LUT *file* import wiring is deferred (needs a
  sandboxed-path decision). No schema change, no new dependency. See
  [ADR 0020](docs/adr/0020-phase6-color-grading.md).
- **Phase 5 — motion, masking & object tracking (`engine/python`, `packages/*`,
  `apps/web-editor`).** Five no-dependency slices on top of the keyframe engine; see
  [ADR 0018](docs/adr/0018-phase5-motion-masking-tracking.md).
  - **Animated transforms render.** The compiler applies `scale`/`x`/`y`/`rotation`
    keyframes as time-varying functions (zoom/punch-in, reframing, rotation) and
    static **audio gain** in the mixer. `opacity` is evaluated but its render is
    deferred to Phase 6 fades (reported, not dropped).
  - **AI `punch_in` tool** (TS + Python, parity-tested, surfaced over MCP) and an
    Inspector **keyframe editor** (one-click punch-in + manual add-keyframe) — both
    build keyframes with the same generator and route through validate→apply→record.
  - **Masking.** `add_mask` now carries geometry (bounds/points/feather/opacity/
    invert) + effect keyframes in free-form params (no schema change); a pure
    Pillow rasterizer composites rectangle/ellipse/polygon masks, static or
    **animated** (mask keyframes), with an Inspector mask panel.
  - **Arbitrary-object tracking seam.** `track_object` generalized to any picked
    region; a pluggable tracker (deterministic manual tracker with correction
    interpolation) drives an animated mask/transform via `boxes_to_keyframes`.
    Automatic detection/segmentation is a documented seam pending a CV dependency
    decision (`detect_faces`/`generate_mask` stay unavailable, not faked).
  - No schema change/migration and no new dependency; 100% coverage on the touched
    deterministic modules.
- **Keyframe evaluation engine — easing + interpolation (`packages/editor-core`,
  `engine/python`).** First slice of Phase 5 (Professional Motion). A pure,
  deterministic engine turns a clip's stored `Keyframe` list into a concrete value
  at any time, mirrored in TypeScript (`editor-core/keyframes.ts`) and Python
  (`effects/keyframes.py`). See
  [ADR 0017](docs/adr/0017-keyframe-evaluation-engine.md).
  - Six easing curves (`linear`, `ease-in`, `ease-out`, `ease-in-out`, `hold`,
    `bezier`) with fixed `0→0`/`1→1` endpoints; `interpolate`/`applyEasing` clamp
    out-of-range progress and fall back to `linear` for unknown names.
  - `evaluateKeyframes(keyframes, property, time)`: holds before the first and
    after the last keyframe, eases between two by the **earlier** keyframe's curve
    ("easing into the next keyframe").
  - `punchInKeyframes(...)`: a pure generator for the canonical zoom/punch-in move
    (two `scale` keyframes), fed into `add_keyframes` by the UI/AI layer.
  - No schema change/migration (pure behavior over the existing `Keyframe` shape).
    Both engines stay at 100% coverage.
  - **Fixed along the way:** the Python `Easing` enum used underscored values
    (`ease_in`, …) that could never match the canonical hyphenated easing names in
    the Zod/JSON schema and AI tools; corrected to
    `ease-in`/`ease-out`/`ease-in-out`.
- **Autosave, projects-folder surfacing, and video export (`apps/web-editor`,
  `apps/desktop`).** Three editor-shell gaps closed; works in both the desktop shell
  and a plain browser, degrading gracefully where a capability is absent. See
  [ADR 0016](docs/adr/0016-autosave-folder-surfacing-and-export-ipc.md).
  - **Correct save.** The `useEditor` store's working timeline is now lifted back
    into the app-level `Project`, so Save (and the AI context) persist the *edited*
    timeline rather than the initial seed. Fixes the Phase 8 "Persist edited timeline
    on Save" defect.
  - **Debounced autosave + no manual path.** Edits autosave ~2 s after you stop; a
    path-less project saves under the default projects folder
    (`FRAMEPILOT_PROJECTS_ROOT` or `~/Documents/FramePilot Projects`) with a safe,
    sandboxed file name — no need to pick a location first. In the browser, autosave
    persists to `localStorage` and restores the last project on reload. A save-state
    chip (Saved / Unsaved / Saving…) replaces the old "Draft" chip.
  - **Surface the folder.** The status-bar location is now clickable and the File
    menu gains "Reveal in folder" / "Open projects folder" (Electron
    `shell.showItemInFolder` / `openPath`).
  - **Export video.** A new Export dialog (preset + caption burn-in) renders through
    the desktop bridge → Python sidecar (`POST /render`), reusing the deterministic,
    auto-validated render path and the existing caption burn-in; it saves first
    (the engine renders from disk) and can reveal the output. A failed/invalid render
    is reported, never returned as a usable file. Browser builds explain that export
    is desktop-only instead of failing opaquely.
  - **IPC surface (approved per CLAUDE.md §5).** Four sandboxed channels added to the
    closed contract: `project:save-default`, `project:dir`, `project:reveal`,
    `render:export`. No timeline/project schema change.
- **MCP server — external AI agents can edit FramePilot (`packages/mcp-server`).** A
  new TypeScript [Model Context Protocol](https://modelcontextprotocol.io) server
  (stdio) lets Claude Desktop, Claude Code, or any MCP client open a project, edit the
  timeline, undo/redo, save, and render. The editing tools are **derived from the
  canonical tool registry** (`@framepilot/ai-sdk`) — adding a registered tool exposes
  it over MCP automatically (parity-tested) — plus session tools (`open_project`,
  `save_project`, `undo`, `redo`, `get_patch_history`). Every edit flows through the
  same `validate → apply → atomic save` pipeline as the app (typed reversible patches,
  never raw JSON mutation); project paths are sandboxed to `FRAMEPILOT_PROJECTS_ROOT`;
  rendering delegates to the Python sidecar (no MoviePy in the MCP process). A shared
  `assembleEdit` helper (extracted from the AI orchestrator) is now the single
  patch-assembly path. A new `mcp-engineer` subagent owns the server and its docs. Adds
  the MIT `@modelcontextprotocol/sdk` dependency (`pnpm license:scan` green). See
  [ADR 0015](docs/adr/0015-mcp-server-over-stdio.md) and the
  [MCP server guide](docs/guides/mcp-server.md).
- **Premium, minimal editor UI/UX pass (`apps/web-editor`).** A UI/UX-only
  refinement toward a flagship NLE feel (Premiere/Resolve/CapCut precision, Linear/
  Things restraint). No engine, schema, or validation change — every gesture still
  commits one validated, reversible patch through `useEditor`. See ADR 0014.
  - **Design system + icons.** Consolidated CSS tokens (4px spacing scale, radii,
    elevation, motion `--dur*/--ease*`, track-type hues, z-scale) with a global
    `prefers-reduced-motion` guard; emoji replaced by `lucide-react` (ISC) icons
    centralised in `components/icons.tsx`. Frame-accurate `formatTimecode(s, fps)
    → HH:MM:SS:FF` everywhere (ruler, clips, transport).
  - **Timeline direct manipulation.** Drag-move (incl. cross-track onto compatible
    lanes), edge-trim handles, razor split-on-click, magnetic snapping to clip
    edges/markers/playhead/origin (Alt disables) with a snap-guide, a draggable
    playhead + click-to-seek, an adaptive frame→second→minute ruler, and
    zoom-to-fit / zoom-to-selection — all via existing patch builders.
  - **Keyboard.** A typed shortcut registry (`editor/shortcuts.ts`) drives the key
    handler, tooltips, and a searchable `?` help overlay (single source of truth):
    transport (Space/J/K/L, frame/second steps, Home/End), editing (split, lift/
    ripple delete, ⌘D duplicate, ⌘C/⌘X/⌘V as patches, [ ] trim, , . nudge),
    selection/nav (Tab, ↑/↓ track, Esc), markers, view, history.
  - **Program monitor.** Frame-step, loop, aspect-ratio letterboxing, and a 9:16
    safe-area guide for Reels framing.
  - **Panels & feedback.** Resizable + collapsible side rails (persisted to
    `localStorage`, view-only), a drag-to-scrub number field (inspector gain), a
    clip right-click context menu (split/duplicate/delete/ripple), and non-blocking
    toasts that replace the inline error list (rejected edit → error toast;
    committed edit → success toast with inline Undo).
  - Audio clips show a waveform **skeleton**; real waveforms/thumbnails are deferred
    pending an `Asset`/bridge contract change (no browser-side media compute).
- **Professional editor UI — three-column NLE workspace (`apps/web-editor`).** The
  renderer was reorganized into a Premiere Pro / DaVinci Resolve / Cursor-style
  layout: a top menu bar, a left **library rail** (Media bin · Effects · Overlays ·
  Captions), a center **stage** (program monitor · toolbar · multi-track timeline), a
  right **AI/inspector rail** (AI chat/plan/edit/agent · clip Inspector · Transcript),
  and a bottom status bar. Every panel drives the same patch-engine-backed store, so
  manual and AI edits share one `validate → apply → record` path. See ADR 0013.
  - **Raw-footage import + asset handling.** A new Media bin imports video/audio/image
    files (intrinsic duration probed from an `HTMLMediaElement` over a session-scoped
    object URL), lists them with kind + duration, and places them on the timeline by an
    "Add" button or by dragging a clip onto a lane. Import appends a schema-validated
    `Asset`; placement is a separate, undoable `add_clip` patch (`import.ts`,
    `MediaBin`, `project.ts#addAsset`, `patch-builders.ts#addClipPatch`).
  - **Effects & Overlays panels.** One-click color-grade presets (warm/cool/high
    contrast/B&W) and transitions (fade/cross-dissolve/push/zoom) on the selected clip,
    and text-overlay insertion at the playhead — each a reversible engine patch
    (`EffectsPanel`, `OverlaysPanel`, `applyColorGradePatch`/`addTransitionPatch`/
    `addTextOverlayPatch`).
  - **AI mode selector** surfaces chat / plan / edit / agent; agent stays an explicit
    Phase-7 informational stub (build order, not faked).
  - **Working program monitor (smooth playback).** The preview `<video>` now follows
    the transport: it plays/pauses with the shared play state. During playback the
    element is the **master clock** — the loop reads its `currentTime` and derives the
    playhead, so the two never fight; `currentTime` is only written when paused
    (scrubbing) or on a real source discontinuity. This fixes both the original
    "stuck on one frame" preview and the subsequent flicker from per-frame re-seeks
    (`PreviewPlayer`, `store.ts#setPlaying`).
  - **Keyboard shortcuts (Premiere / Resolve conventions).** Space/K/L/J transport,
    Backspace/Delete lift-delete (Shift = ripple), S or ⌘K split at the playhead,
    ←/→ frame nudge (Shift = one second), Home/End, M marker, =/- zoom, and
    ⌘Z / ⌘⇧Z / ⌘Y undo-redo — each builds a typed patch through the same store path
    as the toolbar; text fields are never hijacked (`editor/useShortcuts.ts`).
  - **Asset deletion.** Each media-bin item has a remove control that lifts the
    asset's timeline clips (one undoable patch) and then drops the bin entry, so
    deleting media never strands a clip on a missing source (`MediaBin`,
    `project.ts#removeAsset`, `patch-builders.ts#removeAssetClipsPatch`).
  - Coverage held at 100% on the core deterministic modules; the web-editor suite grew
    to 164 tests (import logic, panels, asset deletion, timeline drag-drop, keyboard
    shortcuts, AI agent-mode, transport/preview sync).
- **AI layer — Phase 4 (AI infrastructure, modes, and Review UX).** The AI editing
  layer now sits on top of the timeline/patch engine, enforcing AGENTS.md invariant 5
  end to end: the AI edits **only** through registered, schema-validated tools and the
  human reviews every patch before it applies.
  - **Tool registry (`packages/ai-sdk` + `engine/python/.../ai_tools` mirror).** Each
    tool carries a Zod (TS) / Pydantic (PY) input schema that both validates untrusted
    arguments (strict — unknown args rejected) and is the source the advertised JSON
    Schema is derived from, so the two cannot drift. Mutating tools return typed,
    reversible `Operation`s; read tools return project data; `render_preview`/
    `export_video` are actions. `analyze_silence`, `detect_scenes`, `detect_faces`, and
    `generate_mask` are registered but `available: false` (their engine is Phase 5+) —
    the orchestrator refuses to invoke them rather than fake a result (build order).
  - **Orchestrator (PRD §8.2).** Implements `chat`, `plan`, `edit`, and `autocomplete`.
    It is the **sole** component that turns a model's tool calls into a patch: it
    validates each call's args, runs the tool handler, assembles the `Patch`, runs
    `validatePatch`, and computes a before/after diff. A provider can never return a
    patch, so the tool boundary is structural. `agent`/`review` remain Phase 7 stubs.
  - **Context builder + memory store.** The context builder assembles a deterministic
    `[system, context]` prompt (timeline summary, transcript, selection, platform,
    learned memory). The memory store (PRD §8.7) reads/writes the **existing**
    `Project.aiMemory` field — brand/caption style, pacing, audience, platforms, and
    accepted/rejected edits — with **no schema change / no migration**.
  - **Providers via `fetch` (no SDK dependency).** The Anthropic (Messages API) and
    NVIDIA NIM (OpenAI-compatible) providers call the HTTP APIs directly with an
    injected `fetch` (unit-tested offline); the deterministic `mock` provider stays the
    default. No new runtime dependency added.
  - **Review UX (`apps/web-editor`).** A new **AI** rail panel runs chat/plan/edit
    against the orchestrator and shows a proposed edit as **what / why / before-after**
    with **Apply / Reject**. Apply routes through the same `validate → apply → record`
    store path as a manual edit (so Undo works); Apply/Reject are recorded to project
    memory as learning signals.
  - **Coverage.** TS ai-sdk deterministic modules and the Python `ai_tools`
    schemas/validation/handlers are at **100%**; `pnpm verify` is green (all TS suites +
    268 engine tests). See [ADR 0012](docs/adr/0012-ai-tool-boundary-and-orchestrator.md).
- **Caption burn-in render-wiring — Phase 3.3 (completes Phase 3).** The
  deterministic render engine can now burn caption-track text into a rendered
  output. A new pure module `engine/python/.../render/captions.py` reconstructs a
  caption's text from `project.transcript` by time-range overlap (the same rule
  the editor preview uses) and rasterizes it to an overlay with Pillow's bundled
  font (deterministic, no system-font/ImageMagick dependency, no new package).
  `compile_timeline(..., burn_captions=…)` composites the overlays in the lower
  safe area; the flag is threaded through `RenderOptions`,
  `render`/`render_preview`/`export_video`, the sidecar `/render` and
  `/render/preview` routes, and the CLI (`framepilot render --burn-captions`).
  Soft captions remain the default, so existing renders/goldens are unchanged. A
  caption-timing golden asserts captions appear **only** during their range. **No
  schema change** — caption *style/template* persistence is still deferred to a
  future migration. See
  [ADR 0011](docs/adr/0011-caption-burn-in-render-wiring.md).
- **Cross-language schema sync via an exported JSON Schema (PLAN §1.1).** The TS
  Zod schema (`packages/timeline-schema`) is now the single source of truth for
  the project/timeline data model, and the cross-language contract is a JSON
  Schema *exported from it* (not hand-maintained): `buildProjectJsonSchema()`
  uses `zod/v4`'s native `z.toJSONSchema` (no new dependency), output committed at
  `packages/timeline-schema/schema/project.schema.json` and regenerated via
  `pnpm --filter @framepilot/timeline-schema schema:generate`. A TS drift guard
  (`src/json-schema.test.ts`) asserts regenerated == committed, and a Python
  parity guard (`engine/python/tests/test_schema_parity.py`) asserts the Pydantic
  field-name sets equal the JSON Schema property sets at every level. See
  [ADR 0008](docs/adr/0008-cross-language-schema-sync-via-json-schema.md).
- **Electron desktop shell — Phase 3.1.** The main process is split into small,
  dependency-injected, unit-tested modules under `apps/desktop/electron/` with
  `main.ts` as thin glue: a typed, secure IPC contract (`ipc/contract.ts` — closed
  channel set + `window.framepilot` bridge type, no Electron import); a Python
  sidecar lifecycle manager (`sidecar/manager.ts` — `SidecarManager`
  spawn/health-poll/shutdown state machine with injected spawn/probe/sleep);
  recent-files + crash-recovery stores (`projects/recent-files.ts`,
  `projects/recovery.ts` — injected IO; recovery snapshots the last validated +
  saved project, cleared on clean quit so it survives a crash); and an auto-update
  channel scaffold (`updater/channel.ts` — channel resolution + provider seam, no
  updater dependency yet). 30 tests, 100% coverage on the logic modules. See
  [ADR 0009](docs/adr/0009-desktop-main-process-architecture.md).
- **Manual editor UI — Phase 3.2/3.3.** `apps/web-editor` is now a full manual
  non-linear editor: import a video or create a project, scrub a preview, edit a
  multi-track timeline (trim / split / delete / ripple / move / snap / zoom /
  markers), inspect clips (transform / effects / audio, with audio gain wired to
  `adjust_audio`), and build captions from a transcript (word-level timestamps,
  templates, keyword highlight, burn-in preview, playhead-synced transcript with
  click-to-seek). It is structured as a **pure, framework-agnostic core**
  (`src/editor/`: `store`, `selectors`, `patch-builders`, `captions`, `project`,
  `bridge`) at 100% unit-test coverage plus **thin React components**
  (`src/components/`: Toolbar, TimelineView, PreviewPlayer, Inspector,
  TranscriptView, CaptionEditor, Editor, App). **Every edit — manual or AI —
  flows through one validated, reversible pipeline:** `store.applyUserPatch` runs
  validate → apply → record via `@framepilot/editor-core`, so a manual edit is
  validated before apply and recorded with its inverse (undo/redo), exactly like an
  AI-proposed patch (AGENTS invariant 3); there is no second, unchecked path that
  mutates the timeline. Preview honors render-vs-preview (HTML `<video>` + overlay
  text, never MoviePy — PRD §9.2), and project New/Open/Save go through the desktop
  bridge (`window.framepilot`) with a graceful non-Electron fallback and schema
  validation of opened projects. 92 tests, 100% coverage on the pure core. See
  [editor-ui.md](docs/architecture/editor-ui.md) and
  [ADR 0010](docs/adr/0010-renderer-editor-pure-core-thin-shell.md).
- **Deterministic render & media pipeline (Phase 2).** The Python engine can now
  take a project from file to a validated rendered video, end to end:
  - **Media inspection (PLAN §2.1):** `inspect-media` ffprobe wrapper returning a
    typed `MediaInfo` (duration/fps/resolution/streams), and a sandboxed asset
    indexer (`index_assets`) that resolves every asset through the path sandbox.
  - **Render engine (PLAN §2.2):** a deterministic Timeline→MoviePy compiler
    (video + audio tracks, letterbox-fit to the export preset; caption/overlay/
    effect tracks reported as deferred, never silently dropped) and a `render`
    driver that walks the full job lifecycle (queued → preparing_assets →
    rendering_frames → encoding → validating_output → completed/failed), plus
    `render_preview`/`export_video` wrappers and the 9:16 / 1:1 / 16:9 presets.
  - **Render validation (PLAN §2.3, PRD §9.4):** every render is checked before it
    is reported complete — file exists / non-empty, expected duration within
    tolerance, video/audio streams present, near-fully-black detection
    (`blackdetect`), and audio-clipping detection (`volumedetect`).
  - **Sidecar & CLI (PLAN §2.4):** a FastAPI service (`/render`, `/render/preview`,
    `/validate-render`, `/inspect-media`, `/health`) and the `framepilot`
    CLI (`render`/`validate-render`/`inspect-media`/`serve`) with typed pydantic
    IPC models and JSON output.
  - **Python `ProjectFile` atomic IO (PLAN §1.1 prerequisite):** `load`/`save`
    with temp-file + fsync + atomic rename and the `schemaVersion` envelope
    mirrored from the TS serializer.
  - **Derived media (PLAN §2.1):** low-res proxy generation, audio waveform
    extraction (decoded-PCM → normalised per-bucket peaks), and single-frame /
    evenly-spaced thumbnail extraction.
  - **Background render queue (PLAN §2.2):** `RenderQueue` — submit / poll / list,
    cancel (queued *and* running), retry + bounded auto-retry, and a
    multiprocessing executor that enforces timeouts/cancellation by terminating
    the encode process.
  - **Golden-media tests (PLAN §2.3):** perceptual average-hash + Hamming-distance
    frame comparison with a committed fixture, so a deterministic render is
    asserted frame-correct within tolerance (robust to ffmpeg/codec drift).
  - **Python operation + patch-validator mirror (PLAN §1.2/§1.4):** the full
    `apply`/`invert` operation set and `validate_patch` ported to Python from the
    TS `editor-core` (apply→invert round-trips proven), so the render engine and
    the editor share one operation + validation semantics.

  100% test coverage on every new/implemented module; engine ruff/mypy clean;
  216 tests pass.
- Canonical `.agents/` layout for agent assets: shared skills, rules, slash
  commands, Claude/Codex subagents, and OpenCode config now live under one tree,
  with harness folders acting as adapters.
- **Timeline + patch engine (Phase 1, no AI).** The `@framepilot/editor-core`
  engine: 14 typed, pure, immutable timeline operations plus a `restore_clips`
  inverse primitive, each with `apply` and `invert` (PRD §8.3, PLAN §1.2);
  transactional `applyPatch`, `invertPatch`/`revertPatch`, before/after
  `diffTimeline`, and an undo/redo history stack persisted in the project file
  (PRD §8.4, PLAN §1.3); and `validatePatch` covering every PRD §8.5 check with
  typed, actionable errors (PLAN §1.4). 100% test coverage on all four core
  modules.
- **Schema versioning, migrations, and `project.fp.json` IO (PLAN §1.1).** A
  forward-migration framework keyed on a `schemaVersion` envelope, pure
  serialize/deserialize helpers, atomic (temp-file + rename) file read/write
  exposed via the `@framepilot/timeline-schema/file` subpath, and golden-fixture
  round-trip tests.
- Reversibility design recorded in
  [ADR 0006](docs/adr/0006-reversible-operations-via-restore-clips.md).

### Fixed
- **Python timeline model drift vs the TS source of truth**, caught by the new
  schema-parity guard: the transcript word field was `text` (now `word`),
  `Keyframe.id` was missing (now present), and `assets` was an untyped
  `list[dict]` (now a typed `Asset` model). See
  [ADR 0008](docs/adr/0008-cross-language-schema-sync-via-json-schema.md).
- **`tsc -b --noEmit` TS6310 failure.** Composite-package `typecheck` scripts ran
  `tsc -b --noEmit`, but `--noEmit` is illegally forced onto *referenced* composite
  projects (TS6310: "Referenced project may not disable emit"); they now run
  `tsc -b`. ESLint also now honors `_`-prefixed intentionally-unused bindings.
- Root `pyproject.toml` declared the same package name (`framepilot-engine`) as
  its `engine/python` workspace member, breaking `uv sync` ("two workspace
  members…"). The root is now the non-package workspace root `framepilot-workspace`
  (`package = false`), hosting only shared tooling config. Engine enums modernised
  to `StrEnum` and the `Union[...]` operation alias to `X | Y` to satisfy the
  pinned ruff; a scoped mypy override ignores missing stubs for the untyped
  `moviepy`/`imageio_ffmpeg` libraries.

- Initial production-ready project scaffold (Phase 0): monorepo layout, build/lint/
  typecheck/test tooling, Electron desktop + React web-editor + shared packages,
  Python render-engine package, multi-provider AI config (Anthropic, NVIDIA, mock),
  agent instruction files and skills (incl. security & correctness), `plan/PLAN.md`
  master plan, full `docs/` tree, CI/CD quality gates, Playwright E2E harness,
  governance docs, and MIT license.

