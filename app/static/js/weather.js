import * as THREE from 'three';
import { scene, directionalLight, ambientLight, fillLight, waterMat, setSkyConditions, setCelestialTime, WORLD_HORIZON_HAZE } from './lobby3d.js';

let rainParticles = null;
let rainSound = null;
let emissionSound = null;
const RAIN_CLOCK_PERIOD = 1024;
const RAIN_EPOCH_PERIOD = 32768;
const rainClock = { value: 0 };
const rainEpoch = { value: 0 };
let weatherAudioUnlocked = false;
let desiredRainAudio = { enabled: false, volume: 0 };
let desiredEmissionAudio = { enabled: false, volume: 0 };

const RAIN_VOLUME_FACTOR = 0.5;
const EMISSION_VOLUME_FACTOR = 0.05; // ещё тише

const DEFAULT_FOG_INTENSITY = 0.5;
const DEFAULT_RAIN_INTENSITY = 0.5;
const DEFAULT_CLOUD_CLARITY = 0.5;
const DEFAULT_EMISSION_INTENSITY = 0.5;
let worldTimeMinutes = 480;
let currentClouds = { enabled: false, intensity: DEFAULT_CLOUD_CLARITY };
let currentEmission = { enabled: false, intensity: DEFAULT_EMISSION_INTENSITY };

export function daylightAtMinutes(minutes) {
    const normalized = ((Number(minutes) % 1440) + 1440) % 1440;
    const smoothstep = (start, end) => {
        const t = Math.max(0, Math.min(1, (normalized - start) / (end - start)));
        return t * t * (3 - 2 * t);
    };
    return smoothstep(5 * 60, 8 * 60) * (1 - smoothstep(18 * 60, 21 * 60));
}

export function starlightAtMinutes(minutes) {
    const normalized = ((Number(minutes) % 1440) + 1440) % 1440;
    const smoothstep = (start, end) => {
        const t = Math.max(0, Math.min(1, (normalized - start) / (end - start)));
        return t * t * (3 - 2 * t);
    };
    if (normalized >= 21 * 60) return smoothstep(21 * 60, 22.5 * 60);
    if (normalized < 6 * 60) return 1 - smoothstep(4.5 * 60, 6 * 60);
    return 0;
}

function applyWorldLighting() {
    const daylight = daylightAtMinutes(worldTimeMinutes);
    const starlight = starlightAtMinutes(worldTimeMinutes);
    const clarity = currentClouds.enabled
        ? Math.max(0, Math.min(1, Number(currentClouds.intensity) || 0)) : 1;
    const directNight = 0.07 + 0.06 * clarity;
    const ambientNight = 0.08 + 0.035 * clarity;
    const fillNight = 0.035 + 0.035 * clarity;
    directionalLight.intensity = directNight + (0.43 + 0.92 * clarity - directNight) * daylight;
    ambientLight.intensity = ambientNight + (0.36 + 0.08 * clarity - ambientNight) * daylight;
    fillLight.intensity = fillNight + (0.17 + 0.15 * clarity - fillNight) * daylight;
    directionalLight.color.lerpColors(
        new THREE.Color(0xaec6e4),
        new THREE.Color(0xffe8c2),
        daylight,
    );
    ambientLight.color.setHex(0xffffff);
    if (currentEmission.enabled) {
        directionalLight.color.lerp(new THREE.Color(0xff6666), currentEmission.intensity);
        ambientLight.color.lerp(new THREE.Color(0x882222), currentEmission.intensity);
    }
    setSkyConditions(daylight, clarity, starlight, currentEmission.enabled ? currentEmission.intensity : 0);
    setCelestialTime(worldTimeMinutes);
}

export function applyWorldTime(minutes) {
    const numericMinutes = Number(minutes);
    worldTimeMinutes = Number.isFinite(numericMinutes) ? numericMinutes : 480;
    applyWorldLighting();
}

function setLoopingSound(sound, state) {
    if (!sound) return;
    sound.volume = state.volume;
    if (!state.enabled) {
        sound.pause();
        return;
    }
    if (weatherAudioUnlocked && sound.paused) {
        const request = sound.play();
        request?.catch?.((error) => {
            weatherAudioUnlocked = false;
            console.warn('Weather audio could not be played.', error);
        });
    }
}

function syncWeatherAudio() {
    setLoopingSound(rainSound, desiredRainAudio);
    setLoopingSound(emissionSound, desiredEmissionAudio);
}

function unlockWeatherAudio() {
    if (weatherAudioUnlocked) return;
    weatherAudioUnlocked = true;
    syncWeatherAudio();
}

export function initWeather() {
    if (typeof window.Audio !== 'function') {
        console.warn('Browser audio is unavailable; weather audio is disabled.');
        return;
    }
    rainSound = new window.Audio('/static/audio/rain.mp3');
    emissionSound = new window.Audio('/static/audio/emission.mp3');
    rainSound.loop = true;
    emissionSound.loop = true;
    rainSound.volume = 0;
    emissionSound.volume = 0;
    ['pointerdown', 'keydown', 'touchstart'].forEach((eventName) => {
        window.addEventListener(eventName, unlockWeatherAudio, { capture: true, passive: true });
    });
    // Пытаемся начать автоматически; если браузер запрещает autoplay,
    // следующий пользовательский ввод повторит попытку без отдельной кнопки.
    unlockWeatherAudio();
}

export function applyWeather(settings) {
    settings = settings || {};
    const fog = {
        enabled: settings.fog?.enabled || false,
        intensity: settings.fog?.intensity !== undefined ? settings.fog.intensity : DEFAULT_FOG_INTENSITY
    };
    const rain = {
        enabled: settings.rain?.enabled || false,
        intensity: settings.rain?.intensity !== undefined ? settings.rain.intensity : DEFAULT_RAIN_INTENSITY
    };
    // The stored `sun` field is retained for existing lobbies; it now controls cloud clarity.
    const clouds = {
        enabled: settings.sun?.enabled || false,
        intensity: settings.sun?.intensity !== undefined ? settings.sun.intensity : DEFAULT_CLOUD_CLARITY
    };
    const emission = {
        enabled: settings.emission?.enabled || false,
        intensity: settings.emission?.intensity !== undefined ? settings.emission.intensity : DEFAULT_EMISSION_INTENSITY
    };
    currentClouds = clouds;
    currentEmission = emission;

    // Туман
    scene.fog.density = Math.max(WORLD_HORIZON_HAZE, fog.enabled ? 0.02 * fog.intensity : 0);

    // Вода всегда непрозрачная
    if (waterMat) {
        waterMat.transparent = false;
        waterMat.opacity = 1.0;
    }

    // Дождь
    if (rain.enabled) {
        if (!rainParticles) {
            createRainParticles(rain.intensity);
        } else {
            updateRainIntensity(rain.intensity);
        }
        rainParticles.visible = true;
        desiredRainAudio = { enabled: true, volume: rain.intensity * RAIN_VOLUME_FACTOR };
    } else {
        if (rainParticles) rainParticles.visible = false;
        desiredRainAudio = { enabled: false, volume: 0 };
    }

    applyWorldLighting();

    // Выброс
    if (emission.enabled) {
        const intensity = emission.intensity;
        desiredEmissionAudio = { enabled: true, volume: intensity * EMISSION_VOLUME_FACTOR };
    } else {
        desiredEmissionAudio = { enabled: false, volume: 0 };
    }
    syncWeatherAudio();
}

function createRainParticles(intensity = 0.5) {
    const count = 75000;
    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(count * 3);
    const motion = new Float32Array(count * 2);
    rainClock.value = rainEpoch.value = 0;

    for (let i = 0; i < count; i++) {
        positions[i*3] = (Math.random() - 0.5) * 2000;
        positions[i*3+1] = Math.random() * 500;
        positions[i*3+2] = (Math.random() - 0.5) * 2000;
        const speed = 50 + Math.random() * 100;
        const span = 550 + Math.random() * 100;
        // Целое число оборотов за период часов обеспечивает непрерывный wrap.
        // Подбираем высоту оборота в прежних пределах, сохраняя скорость капли.
        const cycles = Math.max(Math.ceil(RAIN_CLOCK_PERIOD * speed / 650),
            Math.min(Math.floor(RAIN_CLOCK_PERIOD * speed / 550), Math.round(RAIN_CLOCK_PERIOD * speed / span)));
        motion[i*2] = speed;
        motion[i*2+1] = cycles;
    }
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('rainMotion', new THREE.BufferAttribute(motion, 2));
    // Положение в шейдере достигает -50..600 по Y и всей области2000×2000.
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0,275,0), Math.hypot(1000,325,1000));

    // Маленькая текстура капли
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 8;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.beginPath();
    ctx.ellipse(2, 4, 1, 3, 0, 0, Math.PI*2);
    ctx.fill();
    const texture = new THREE.CanvasTexture(canvas);

    const material = new THREE.PointsMaterial({
        color: 0xaaaaaa,
        size: 0.3 + intensity,
        map: texture,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false
    });
    material.customProgramCacheKey = () => 'world-rain-motion-v1';
    material.onBeforeCompile = shader => {
        shader.uniforms.worldRainClock = rainClock;
        shader.uniforms.worldRainEpoch = rainEpoch;
        shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>
            uniform float worldRainClock;
            uniform float worldRainEpoch;
            attribute vec2 rainMotion;
            float worldRainHash(vec2 key) {
                vec3 p = fract(vec3(key.xyx) * 0.1031);
                p += dot(p, p.yzx + 33.33);
                return fract((p.x + p.y) * p.z);
            }
        `).replace('#include <begin_vertex>', `#include <begin_vertex>
            float rainSpan = ${RAIN_CLOCK_PERIOD.toFixed(1)} * rainMotion.x / rainMotion.y;
            float rainInitialPhase = (rainSpan - 50.0 - position.y) / rainSpan;
            float rainPhase = worldRainClock * rainMotion.y / ${RAIN_CLOCK_PERIOD.toFixed(1)} + rainInitialPhase;
            float rainCycle = mod(worldRainEpoch * rainMotion.y + floor(rainPhase), ${RAIN_EPOCH_PERIOD.toFixed(1)});
            transformed.y = rainSpan - 50.0 - fract(rainPhase) * rainSpan;
            if (rainCycle > 0.5) {
                float rainSeed = dot(position.xz, vec2(0.2371, 0.5947));
                transformed.x = (worldRainHash(vec2(rainSeed, rainCycle)) - 0.5) * 2000.0;
                transformed.z = (worldRainHash(vec2(rainCycle, rainSeed + 17.13)) - 0.5) * 2000.0;
            }
        `);
    };

    rainParticles = new THREE.Points(geometry, material);
    scene.add(rainParticles);
}

function updateRainIntensity(intensity) {
    if (!rainParticles) return;
    rainParticles.material.size = 0.3 + intensity;
}

export function updateRain(deltaTime) {
    if (!rainParticles || !rainParticles.visible) return;
    if (!Number.isFinite(deltaTime) || deltaTime <= 0) return;
    const elapsed = rainClock.value + deltaTime;
    rainEpoch.value = (rainEpoch.value + Math.floor(elapsed / RAIN_CLOCK_PERIOD)) % RAIN_EPOCH_PERIOD;
    rainClock.value = elapsed % RAIN_CLOCK_PERIOD;
}
