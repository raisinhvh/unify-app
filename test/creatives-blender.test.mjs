import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const { createBlenderLauncher, blenderCandidates } = await import(process.env.UNIFY_BLENDER_TEST_MODULE
  ? pathToFileURL(process.env.UNIFY_BLENDER_TEST_MODULE).href : '../dist/creatives/blender.mjs');

const fake = `
process.stdout.write('Blender banner\\n@@un');
setTimeout(() => process.stdout.write('ify '+JSON.stringify({id:0,ok:true})+'\\n'), 10);
let buffer='';
process.stdin.on('data', chunk => {
  buffer+=chunk;
  let pos;
  while ((pos=buffer.indexOf('\\n'))>=0) {
    const cmd=JSON.parse(buffer.slice(0,pos)); buffer=buffer.slice(pos+1);
    if(cmd.code==='hang') continue;
    if(cmd.code==='die') { process.stderr.write('Helpful crash detail\\n'); process.exit(7); }
    const reply='@@unify '+JSON.stringify({id:cmd.id,ok:true,output:cmd.code,subjects:[],checks:[]})+'\\n';
    process.stdout.write(reply.slice(0,4)); setTimeout(() => process.stdout.write(reply.slice(4)), 5);
  }
});
process.stdin.on('end', () => process.exit(0));
`;

const folders = [];
async function folder() {
  const dir = await mkdtemp(join(tmpdir(), 'unify-creatives-é-'));
  folders.push(dir);
  return dir;
}
test.after(() => Promise.all(folders.map(dir => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))));
function launcher(dataFolder) {
  return createBlenderLauncher({ dataFolder, log() {}, spawnCommand: { executable: process.execPath, args: ['-e', fake] } });
}

test('protocol decodes split replies, queues sends, and exits on stdin EOF', async () => {
  const dir = await folder();
  const session = await launcher(dir).start(dir);
  try {
    const [one, two] = await Promise.all([session.send({ op: 'run', code: 'héllo' }), session.send({ op: 'run', code: 'second' })]);
    assert.equal(one.id, 1);
    assert.equal(one.output, 'héllo');
    assert.equal(two.id, 2);
    assert.equal(two.output, 'second');
  } finally { await session.close(); }
  assert.equal(session.alive, false);
});

test('timeout kills Blender and rejects queued sends', async () => {
  const dir = await folder();
  const session = await launcher(dir).start(dir);
  const stuck = session.send({ op: 'run', code: 'hang' }, 45);
  const queued = session.send({ op: 'run', code: 'next' });
  await assert.rejects(stuck, /script ran for more than 1 seconds/);
  await assert.rejects(queued, /restarted/);
  assert.equal(session.alive, false);
});

test('unexpected exit reports diagnostics to active and queued callers', async () => {
  const dir = await folder();
  const session = await launcher(dir).start(dir);
  const active = session.send({ op: 'run', code: 'die' });
  const queued = session.send({ op: 'run', code: 'next' });
  await assert.rejects(active, /Helpful crash detail/);
  await assert.rejects(queued, /Helpful crash detail/);
  assert.equal(session.alive, false);
});

const real = process.env.UNIFY_SKIP_BLENDER !== '1' && ((await blenderCandidates()).find(path => path.toLowerCase().includes('blender')) || undefined);

test('Blender opens empty stage, captures and preserves image dimensions', { skip: !real }, async () => {
  const dir = await folder();
  const client = createBlenderLauncher({ dataFolder: dir, log() {} });
  await client.choose(real);
  const session = await client.start(dir);
  try {
    const opened = await session.send({ op: 'open', width: 288, height: 512 });
    assert.equal(opened.ok, true, opened.error);
    assert.equal(opened.checks[0].text, 'Size is 288 x 512');
    const staged = await session.send({ op: 'run', code: `bpy.ops.mesh.primitive_cube_add()\ncube = bpy.context.object\nsubject('Hero', [cube])\nprint('ready')` });
    assert.equal(staged.ok, true, staged.error);
    assert.equal(staged.output.trim(), 'ready');
    assert.equal(staged.subjects[0].name, 'Hero');
    const image = join(dir, 'stage.jpg');
    const captured = await session.send({ op: 'capture', file: image, view: 'front', longSide: 256 });
    assert.equal(captured.ok, true, captured.error);
    assert.deepEqual([captured.width, captured.height], [144, 256]);
    assert.ok((await stat(image)).size > 500);
    for (const view of ['camera', 'back', 'left', 'right', 'top']) {
      const reply = await session.send({ op: 'capture', view, file: join(dir, `${view}.jpg`), longSide: 192 });
      assert.equal(reply.ok, true, `${view}: ${reply.error}`);
    }
    const close = await session.send({ op: 'capture', file: join(dir, 'close.jpg'), view: 'camera', subject: 'Hero', longSide: 192 });
    assert.equal(close.ok, true, close.error);
    const framed = await session.send({ op: 'run', code: `frame_subjects(['Hero'])\nprint(bpy.context.scene.camera.location[:], bpy.context.scene.camera.data.shift_x, bpy.context.scene.camera.data.shift_y)\nbpy.context.scene.render.resolution_x = 10` });
    assert.equal(framed.ok, true, framed.error);
    assert.ok(framed.subjects[0].box.x > 0 && framed.subjects[0].box.x < 1 && framed.subjects[0].box.y >= 0 && framed.subjects[0].box.y + framed.subjects[0].box.height <= 1, JSON.stringify(framed.subjects) + framed.output);
    const lit = await session.send({ op: 'run', code: `bpy.ops.object.light_add(type='AREA', location=(2,-3,4))\nbpy.context.object.data.energy=600` });
    assert.equal(lit.ok, true, lit.error);
    const eevee = await session.send({ op: 'capture', file: join(dir, 'eevee.jpg'), view: 'camera', longSide: 192 });
    assert.equal(eevee.ok, true, eevee.error);
    const saved = await session.send({ op: 'save', blend: join(dir, 'scene.blend') });
    assert.equal(saved.ok, true, saved.error);
    const rendered = await session.send({ op: 'render', file: join(dir, 'render.png'), samples: 1 });
    assert.equal(rendered.ok, true, rendered.error);
    assert.deepEqual([rendered.width, rendered.height], [288, 512]);
    const grey = await session.send({ op: 'run', code: `print([round(v, 2) for v in material('Grey', '#808080').diffuse_color])` });
    assert.equal(grey.output.trim(), '[0.22, 0.22, 0.22, 1.0]');
    const failure = await session.send({ op: 'run', code: `print('before')\nraise SystemExit('stopped')` });
    assert.equal(failure.ok, false);
    assert.match(failure.error, /SystemExit: stopped.*line 2: raise SystemExit/);
    assert.match(failure.output, /before/);
    const restored = await session.send({ op: 'open', blend: join(dir, 'scene.blend'), width: 288, height: 512 });
    assert.equal(restored.ok, true, restored.error);
    for (const name of ['reopened.png', 'reopened-again.png']) {
      const again = await session.send({ op: 'render', file: join(dir, name), samples: 1 });
      assert.equal(again.ok, true, again.error);
      const bytes = (await readFile(join(dir, name))).toString('latin1');
      assert.equal(bytes.includes('scene.blend') || bytes.includes('tEXtFile'), false, `${name} carries the path of the scene`);
    }
    const namespace = await session.send({ op: 'run', code: `print('cube' in globals(), bpy.data.objects.get('_unify_capture_camera') is None)` });
    assert.equal(namespace.output.trim(), 'False True');
    const script = await readFile(join(dir, 'runtime', 'sceneServer.py'), 'utf8');
    assert.match(script, /def frame_subjects/);
  } finally { await session.close(); }
});

test('scene motion restores transforms and subject cutouts retain lighting', { skip: !real }, async () => {
  const dir = await folder();
  const client = createBlenderLauncher({ dataFolder: dir, log() {} });
  await client.choose(real);
  const session = await client.start(dir);
  try {
    assert.equal((await session.send({ op: 'open', width: 192, height: 192 })).ok, true);
    const staged = await session.send({ op: 'run', code: `
bpy.ops.mesh.primitive_cube_add(location=(0, 0, 0))
hero = bpy.context.object
hero.data.materials.append(material('Red', '#dd4030'))
subject('Hero', [hero])
bpy.ops.mesh.primitive_cube_add(location=(1, -1, 0))
blocker = bpy.context.object
blocker.data.materials.append(material('Blue', '#3060dd'))
subject('Blocker', [blocker])
bpy.ops.object.light_add(type='AREA', location=(2, -3, 5))
lamp = bpy.context.object
lamp.data.energy = 500
lamp.data.shape = 'DISK'
lamp.data.size = 5
` });
    assert.equal(staged.ok, true, staged.error);
    assert.deepEqual(staged.changed, ['Blocker', 'Hero']);
    const motionStart = performance.now();
    const moved = await session.send({ op: 'run', code: `
hero.location.x += 0.4
hero.rotation_euler.z = 0.4
hero.data.materials[0].diffuse_color = (0.7, 0.04, 0.03, 1)
hero.data.materials[0].node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.7, 0.04, 0.03, 1)
lamp.location.x += 0.3
lamp.data.energy += 25
bpy.context.scene.camera.location.z += 0.2
bpy.context.scene.camera.data.lens += 2
def state_bytes():
    return repr(tuple((o.name, tuple(o.location), o.rotation_mode, tuple(o.rotation_euler),
                       tuple(o.rotation_quaternion), tuple(o.rotation_axis_angle), tuple(o.scale),
                       tuple(tuple(row) for row in o.matrix_basis), tuple(tuple(row) for row in o.matrix_world),
                       (o.data.lens, o.data.shift_x, o.data.shift_y) if o.type == 'CAMERA' else None,
                       (o.data.energy, tuple(o.data.color)) if o.type == 'LIGHT' else None,
                       (tuple(o.data.materials[0].diffuse_color), tuple(o.data.materials[0].node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value)) if o.type == 'MESH' else None)
                      for o in sorted(bpy.context.scene.objects, key=lambda obj: obj.name))).encode()
bpy.context.view_layer.update()
expected_state = state_bytes()
`, motion: { folder: join(dir, 'motion'), frames: 3, longSide: 96 } });
    assert.equal(moved.ok, true, moved.error);
    assert.deepEqual(moved.changed, ['Hero']);
    assert.ok(moved.motion.length <= 3);
    console.log(`motion: ${moved.motion.length} frame(s), ${Math.round(performance.now() - motionStart)} ms including protocol and checks`);
    for (const file of moved.motion) assert.ok((await stat(file)).size > 100);
    const restored = await session.send({ op: 'run', code: `print(state_bytes() == expected_state)\nif state_bytes() != expected_state:\n print(state_bytes())\n print(expected_state)` });
    assert.equal(restored.output.trim(), 'True');
    assert.deepEqual(restored.changed, []);
    const meshChanged = await session.send({ op: 'run', code: `hero.data.vertices[0].co.x += 0.1` });
    assert.deepEqual(meshChanged.changed, ['Hero']);
    const colorChanged = await session.send({ op: 'run', code: `hero.data.materials[0].diffuse_color = (0.2, 0.4, 0.3, 1)` });
    assert.deepEqual(colorChanged.changed, ['Hero']);
    const settings = await session.send({ op: 'run', code: `
def render_state():
    r = bpy.context.scene.render
    return repr((r.engine, r.film_transparent, r.image_settings.color_mode, r.filepath,
                 bpy.context.scene.cycles.samples, tuple((o.name, o.visible_camera) for o in bpy.context.scene.objects)))
before_render = render_state()
` });
    assert.equal(settings.ok, true, settings.error);
    const unknown = await session.send({ op: 'render', file: join(dir, 'unknown.png'), subjects: ['Missing'] });
    assert.equal(unknown.ok, false);
    assert.match(unknown.error, /Missing.*Blocker.*Hero/);
    for (const name of ['Hero', 'Blocker']) {
      const file = join(process.env.UNIFY_BLENDER_EXAMPLES_FOLDER || dir, `${name}.png`);
      const renderStart = performance.now();
      const reply = await session.send({ op: 'render', file, subjects: [name], samples: 2 });
      assert.equal(reply.ok, true, reply.error);
      console.log(`${name} cutout: ${Math.round(performance.now() - renderStart)} ms`);
      const checked = await session.send({ op: 'run', code: `
image = bpy.data.images.load(${JSON.stringify(file)}, check_existing=False)
try:
    pixels = list(image.pixels)
    alpha = pixels[3::4]
    print(len(alpha), sum(a > 0.5 for a in alpha), sum(a == 0 for a in alpha))
finally:
    bpy.data.images.remove(image)
` });
      assert.equal(checked.ok, true, checked.error);
      const [total, filled, clear] = checked.output.trim().split(' ').map(Number);
      assert.equal(total, 192 * 192);
      assert.ok(filled > 50 && clear > 50, `${name} is not a transparent cutout: ${checked.output}`);
    }
    const settingsRestored = await session.send({ op: 'run', code: `print(render_state() == before_render)` });
    assert.equal(settingsRestored.output.trim(), 'True');
  } finally { await session.close(); }
});

test('Blender renders frames of a moving cube and looks at one of them', { skip: !real }, async () => {
  const dir = await folder();
  const client = createBlenderLauncher({ dataFolder: dir, log() {} });
  await client.choose(real);
  const session = await client.start(dir);
  try {
    assert.equal((await session.send({ op: 'open', width: 256, height: 144, fps: 24 })).ok, true);
    const staged = await session.send({ op: 'run', code: `
bpy.ops.mesh.primitive_cube_add(location=(-2, 0, 0))
cube = bpy.context.object
cube.keyframe_insert('location', frame=1)
cube.location.x = 2
cube.keyframe_insert('location', frame=3)
subject('Cube', [cube])
bpy.ops.object.light_add(type='SUN')
bpy.context.scene.frame_set(1)
print(bpy.context.scene.render.fps)
` });
    assert.equal(staged.ok, true, staged.error);
    assert.equal(staged.output.trim(), '24');
    const frames = join(dir, 'frames');
    const rendered = await session.send({ op: 'frames', folder: frames, first: 1, count: 3, samples: 4, scale: 0.5 });
    assert.equal(rendered.ok, true, rendered.error);
    assert.deepEqual([rendered.width, rendered.height], [128, 72]);
    assert.deepEqual((await readdir(frames)).sort(), ['000000.jpg', '000001.jpg', '000002.jpg']);
    const pictures = await Promise.all([0, 1, 2].map(index => readFile(join(frames, `00000${index}.jpg`))));
    assert.ok(!pictures[0].equals(pictures[1]) && !pictures[1].equals(pictures[2]));
    for (const frame of [1, 3]) {
      const looked = await session.send({ op: 'capture', file: join(dir, `${frame}.jpg`), view: 'camera', longSide: 192, frame });
      assert.equal(looked.ok, true, looked.error);
    }
    assert.ok(!(await readFile(join(dir, '1.jpg'))).equals(await readFile(join(dir, '3.jpg'))));
    const after = await session.send({ op: 'run', code: `r = bpy.context.scene.render\nprint(bpy.context.scene.frame_current, r.resolution_x, r.resolution_y, r.image_settings.file_format)` });
    assert.equal(after.output.trim(), '1 256 144 PNG');
  } finally { await session.close(); }
});
