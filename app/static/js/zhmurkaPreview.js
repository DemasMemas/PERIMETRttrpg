import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { releaseLocationModel, whenLocationModelReady } from './locationModelAssets.js';
import { createMutantModel } from './mutantModels.js';

const labels = {
    idle: 'Стойка', walk: 'Ходьба', run: 'Бег', jump: 'Прыжок', paw_strike: 'Удар лапой',
    bite: 'Укус', roar: 'Рёв', pounce_attack: 'Напрыгивание', finisher: 'Добивание',
    hit_reaction: 'Ранение', death: 'Смерть / потеря сознания',
};
const views = {
    game: [2.65, 2.65, 3.6], side: [2.75, .6, 0], front: [0, .65, 2.75],
    rear: [0, .65, -2.75], top: [0, 3.4, .01],
};
const byId = id => document.getElementById(id);
const viewport = byId('model-view');
const picker = byId('clip');
const timeline = byId('timeline');
const status = byId('status');
const controlsToEnable = [picker, timeline, ...['play', 'restart', 'back', 'forward'].map(byId)];
const number = new Intl.NumberFormat('ru', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.domElement.setAttribute('aria-label', 'Трёхмерная модель Жмурки');
viewport.prepend(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x30382f);
const camera = new THREE.PerspectiveCamera(36, 1, .05, 25);
const orbit = new OrbitControls(camera, renderer.domElement);
orbit.enableDamping = true;
orbit.minDistance = 1.0;
orbit.maxDistance = 9;
orbit.maxPolarAngle = Math.PI * .50;
function setView(view) {
    orbit.target.set(0, .48, 0);
    camera.position.set(...views[view]).add(orbit.target);
    orbit.update();
}
setView('game');
document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => setView(button.dataset.view)));

scene.add(new THREE.HemisphereLight(0xfff4de, 0x777c70, 1.55));
const sun = new THREE.DirectionalLight(0xfff1d6, 2.2);
sun.position.set(2.1, 4, 3);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, { left: -2, right: 2, bottom: -2, top: 2, near: .5, far: 8 });
sun.shadow.normalBias = .016;
scene.add(sun);
const floor = new THREE.Mesh(new THREE.PlaneGeometry(30, 30), new THREE.MeshStandardMaterial({ color: 0x4e554b, roughness: .96 }));
floor.rotation.x = -Math.PI / 2;
floor.position.y = -.012;
floor.receiveShadow = true;
scene.add(floor, new THREE.GridHelper(10, 20, 0x737a6e, 0x5c6558));

let model, mixer, action;
let clips = new Map();
let time = 0;
let playing = true;

function setPlaying(value) {
    playing = value;
    byId('play').textContent = value ? 'Пауза' : 'Играть';
}

function sample(value) {
    const duration = action.getClip().duration;
    time = THREE.MathUtils.clamp(value, 0, duration);
    action.time = time;
    mixer.update(0);
    timeline.value = String(time);
    byId('time').value = `${number.format(time)} / ${number.format(duration)} с`;
}

function selectClip(name, start = 0) {
    mixer.stopAllAction();
    action = mixer.clipAction(clips.get(name)).reset().setLoop(THREE.LoopOnce).play();
    timeline.max = String(action.getClip().duration);
    sample(start);
}

async function loadVariant(variant) {
    const oldTime = time;
    const oldClip = picker.value;
    mixer?.stopAllAction();
    action = null;
    if (model) {
        model.removeFromParent();
        releaseLocationModel(model);
        model.traverse(child => child.material?.dispose());
    }
    controlsToEnable.forEach(control => { control.disabled = true; });
    status.hidden = false;
    status.textContent = 'Загружается модель Жмурки…';
    const loading = createMutantModel('Жмурка', renderer.outputColorSpace, variant);
    model = loading;
    await whenLocationModelReady(loading);
    if (model !== loading) return;
    const rig = model.children.find(child => child.animations?.length);
    if (!rig) {
        status.textContent = 'Не удалось загрузить модель или клипы.';
        return;
    }
    clips = new Map(rig.animations.map(clip => [clip.name, clip]));
    picker.replaceChildren(...Object.entries(labels).filter(([name]) => clips.has(name))
        .map(([name, label]) => new Option(label, name)));
    picker.value = clips.has(oldClip) ? oldClip : 'idle';
    mixer = new THREE.AnimationMixer(rig);
    scene.add(model);
    selectClip(picker.value, oldTime);
    status.hidden = true;
    controlsToEnable.forEach(control => { control.disabled = false; });
}

picker.addEventListener('change', () => selectClip(picker.value));
byId('variant').addEventListener('change', event => loadVariant(event.target.value));
timeline.addEventListener('input', () => { setPlaying(false); sample(Number(timeline.value)); });
byId('play').addEventListener('click', () => {
    if (!playing && time >= action.getClip().duration) sample(0);
    setPlaying(!playing);
});
byId('restart').addEventListener('click', () => { sample(0); setPlaying(true); });
for (const [id, sign] of [['back', -1], ['forward', 1]]) {
    byId(id).addEventListener('click', () => {
        setPlaying(false);
        sample((Math.round(time * 30) + sign) / 30);
    });
}

new ResizeObserver(([entry]) => {
    const { width, height } = entry.contentRect;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
}).observe(viewport);

let previous = 0, measuredAt = 0, rendered = 0, updated = 0;
renderer.setAnimationLoop(now => {
    const delta = Math.min((now - (previous || now)) / 1000, .1);
    previous = now;
    if (action && playing && delta > 0) {
        const duration = action.getClip().duration;
        const next = time + delta * Number(byId('speed').value);
        const loop = byId('loop').checked;
        sample(loop ? next % duration : next);
        if (!loop && next >= duration) setPlaying(false);
        updated++;
    }
    orbit.update();
    renderer.render(scene, camera);
    rendered++;
    if (now - measuredAt >= 700) {
        const scale = 1000 / (now - measuredAt);
        byId('rate').value = `${Math.round(rendered * scale)} кадр/с · ${Math.round(updated * scale)} обновлений позы/с`;
        measuredAt = now;
        rendered = updated = 0;
    }
});
loadVariant('');
