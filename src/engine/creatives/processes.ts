/** What every creative agent is told about its tools and format. There are no built-in styles. */
import { join } from 'node:path';
import { featureOn } from '../unify/optionalFeatures';
import type { Style } from './styles';
import type { Creative, CreativeNoteFile } from './types';

const MAX_LISTED_FILES = 100;

/** The style's own words, and where the rest of its folder is. */
function styleText(style: Style): string {
  const more = style.files.length - MAX_LISTED_FILES;
  return [
    `How to work (${style.name}). Where this differs from the general notes below or from what you would do by habit, this decides:\n${style.instructions}`,
    style.files.length
      ? [
        `The files of this style are in ${style.folder}. Read a text when the style calls for it, and look at its pictures before your first step: they show how the result should look, not what should be in it.`,
        ...style.files.slice(0, MAX_LISTED_FILES).map(file => `- ${join(style.folder, file.path)}`),
        ...(more > 0 ? [`- and ${more} more`] : []),
      ].join('\n')
      : '',
  ].filter(Boolean).join('\n\n');
}

/** The prompt that starts a creative. Without a style the brief alone decides the look. `assets` are the mentioned files with their absolute paths. */
export function startPrompt(creative: Creative, style: Style | undefined, assets: { mention: string; path: string }[]): string {
  const { width, height, fps } = creative.format;
  const video = creative.kind === 'video';
  return [
    `Make a ${creative.kind}: ${creative.brief}`,
    'Take the brief literally: the characters, places and things it names, and those of the game or project it is about, are the real ones. Never swap them for look-alikes you made up.',
    assets.length ? `Files the user mentioned:\n${assets.map(asset => `- @${asset.mention}: ${asset.path}`).join('\n')}` : '',
    video
      ? `Format: ${creative.format.label}, ${width} x ${height}, ${fps} frames a second. Compose for this shape.`
      : `Format: ${creative.format.label}, ${width} x ${height}. Compose for this shape. Unify saves the final picture at exactly this size.`,
    style ? styleText(style) : '',
    (video ? videoGuide() : pictureGuide()) + (style ? LEARN_GUIDE : ''),
  ].filter(Boolean).join('\n\n');
}

/** Only with a style, because there is nothing to change without one. */
const LEARN_GUIDE = `\n- When the user corrects something that should hold for every piece in this style, suggest it with creative_suggest_style after you have acted on it: a short title, a plain description and small edits. Only what they really said, never your own taste or what only fits this piece. They decide, so do not wait for an answer, and never change the style's files yourself.`;

/** What an agent may use besides the creative tools, without the features the user turned off. */
function helpers(kind: Creative['kind']): string {
  return [
    featureOn('features.images') ? 'generate_image' : '',
    kind === 'video' && featureOn('features.sounds') ? 'generate_sound' : '',
    'toolpacks',
    featureOn('features.workflows') ? 'workflows' : '',
    'your own scripts',
  ].filter(Boolean).join(', ');
}

const videoGuide = (): string => `The user is watching this video come together live, on a timeline of clips that they can edit too.
- Use whatever Unify offers you that fits: ${helpers('video')}. Keep working files in this chat's own folder, never in the user's project.
- The screen stays empty until the first clip, and the user is waiting in front of it. So your first tool call, or the one right after reading the style, is creative_edit: a plain coloured clip with a short title for every scene, in order and at about the right length. Do this before you look through the project, gather footage or render anything.
- Then replace them one by one. Put each recording, picture or sound on the timeline as soon as it exists, never all of them together at the end.
- Before a long stretch of work that does not change the video, say in one short sentence what you are doing. The user reads it in a small chat beside the video, so write no code, file paths or tool names there.
- Save a milestone at every stage worth going back to.
- Build and change the video with creative_edit: one call for several clips is one step. Keep every piece its own clip, and never flatten pieces into one file in your own scripts.
- Do colour and light with effects, not by baking them into the files.
- Work in small visible steps, each with a plain label of what changed.
- creative_picture shows the clip list with its problems, and moments of the video. creative_footage looks inside a recording before you use it.
- The user edits the same clips by hand. Keep what they set: Unify refuses to change it unless a later note from them asks for it, then send replace_user_edits.
- To remake a picture or recording, use change with the new file, so its place and time stay.
- There is also a 3D scene, closed until you need it. creative_look opens it and explains its helpers, creative_stage changes it, and creative_render renders a span of it into a clip or a single frame into a picture. Skip it when the brief does not call for it.
- The user can send a note at any time. Notes arrive at the end of a creative tool's result. Act on them in your next step, before anything else, and say so in its label.
- Keep going until the video is finished. Do not stop to ask for approval. Ask only when you cannot continue without an answer.
- When it is finished, check it with creative_picture and sheet, then call creative_finish. Unify does not export it; the user does.`;

const pictureGuide = (): string => `The user is watching this picture come together live, in steps. The picture is a list of layers with effects, and the user sees the same list.
- Use whatever Unify offers you that fits: ${helpers('thumbnail')}. Keep working files in this chat's own folder, never in the user's project.
- Save a milestone at every stage worth going back to.
- Build and change the picture with creative_edit. Make a separate layer for every piece the user might want to move or change, and never flatten pieces into one image in your own scripts.
- Do colour and light with effects, not by baking them into the files.
- Work in small visible steps, each with a plain label of what changed ("Made the sky darker so the golem stands out").
- creative_picture shows the layers with their exact values and the composed picture.
- The user edits the same layers by hand. Keep what they set: Unify refuses to change it unless a later note from them asks for it, then send replace_user_edits.
- To remake an image, use change with the new file, so its placement and effects stay.
- There is also a 3D scene, closed until you need it. creative_look opens it and explains its helpers, creative_stage changes it, and creative_render renders it into a layer. Skip it when the brief does not call for it.
- The user can send a note at any time. Notes arrive at the end of a creative tool's result. Act on them in your next step, before anything else, and say so in its label.
- Keep going until the picture is finished. Do not stop to ask for approval. Ask only when you cannot continue without an answer.
- When it is finished, look at it with creative_picture, then call creative_finish.`;

/** Sent with the first scene tool result, so a creative made without the 3D scene never carries it. */
export const SCENE_GUIDE = `How the 3D scene (Blender, bpy) works:
- Do not change the render resolution. Unify sets it to the format.
- One creative_stage call is one visible step: a short script and a label in plain words of what the user will see change ("Dropped the camera low so the golem towers"). Many small steps, never one giant script.
- Scripts share their variables. bpy, mathutils, math and random are ready, and so are these helpers:
  - subject(name, objects=(), backdrop=False): the collection for one subject, made if needed; adds the objects to it. Put everything that belongs to one character, prop or piece of scenery in one subject, because the user sees, marks and talks about subjects by these names, and creative_render can render them on their own. Set backdrop for floors, skies and walls.
  - import_asset(path, name): imports a model (fbx, obj, gltf, glb, stl, ply, usd, blend) as a subject and returns its root object. Images are not imported; load them as textures or reference planes.
  - material(name, color, roughness=0.6, metallic=0.0, emission=0.0): a simple material; color is a hex string or an (r, g, b) tuple.
  - look_at(object, target): turns a camera, light or object towards a point or another object.
  - frame_subjects(names, margin=0.06): moves the camera along its view direction and shifts the lens so these subjects fill the frame.
  - remove_subject(name): deletes a subject and everything in it.
- The scene is not the picture. The user sees the picture change when you render it into layers with creative_render.
- Every result shows you the new view, the subjects with their place in the frame, and the checks.`;

/** The same for a video, whose scene also has time. */
export const VIDEO_SCENE_GUIDE = `${SCENE_GUIDE.replace('The scene is not the picture. The user sees the picture change when you render it into layers with creative_render.', 'The scene is not the video. The user sees it change when you render it into clips with creative_render, by first and last frame.')}
- The scene has the video's frame rate and starts at frame 1. Animate with keyframes, and use one stretch of frames and one camera per shot.`;

export const resumePrompt = (creative: Creative): string =>
  `Continue this creative from where you stopped. Call creative_picture first to see the ${creative.kind === 'video' ? 'clips' : 'layers'} as they are now.${creative.scene ? ' creative_look shows the 3D scene.' : ''}`;

/** What the user already asked for, for an agent that starts over. */
export const earlierNotesText = (notes: { text: string; files?: CreativeNoteFile[] }[]): string => [
  'You are taking this over from an agent that already worked on it. The user sent it these notes, oldest first. They still count, so keep what was changed because of them:',
  ...notes.map(note => `- ${note.text}${filesText(note.files)}`),
].join('\n');

const filesText = (files: CreativeNoteFile[] | undefined): string =>
  files?.length ? `\n  Attached (look at them): ${files.map(file => file.path).join(', ')}` : '';

/** Notes as the agent reads them. `subjects` are the names under the marked area. */
export function notesText(notes: { text: string; files?: CreativeNoteFile[]; area?: { x: number; y: number; width: number; height: number }; subjects: string[] }[]): string {
  const percent = (value: number): string => `${Math.round(value * 100)}%`;
  return [
    notes.length === 1 ? 'The user just sent this note. Act on it in your next step:' : 'The user just sent these notes. Act on them in your next step:',
    ...notes.map(note => {
      const place = note.area
        ? ` (marked area of the picture: from ${percent(note.area.x)} across and ${percent(note.area.y)} down, ${percent(note.area.width)} wide and ${percent(note.area.height)} high${note.subjects.length ? `; it covers ${note.subjects.join(', ')}` : ''})`
        : '';
      return `- ${note.text || 'See the attached files.'}${place}${filesText(note.files)}`;
    }),
  ].join('\n');
}
