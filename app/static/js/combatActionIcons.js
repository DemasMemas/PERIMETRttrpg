// The same glyphs are used by the equipment card and the combat dialog.
const reticle = '<circle cx="12" cy="12" r="6"/><path d="M12 2v5m0 10v5M2 12h5m10 0h5"/>';
const cartridge = (x, y, scale = 1, angle = 45) => `<path transform="translate(${x} ${y}) rotate(${angle}) scale(${scale})"
    d="M-2 6V-2c0-2 1-3.8 2-5 1 1.2 2 3 2 5v8zM-2 1h4"/>`;
const wind = '<path d="m3 13 4-4m-5 9 5-5m-2 9 3-3"/>';
const duplex = cartridge(8, 11, .8) + cartridge(16, 14, .8);
const blade = '<path d="m6 16 10-12 4-1-1 4-10 12m-6-4 8 6m-6-4-3 4"/>';
const hammer = '<path d="M10 9v12h4V9M5 4h14v5H5z" transform="rotate(32 12 12)"/>';
const grab = '<path d="M9 14V6a2 2 0 0 1 4 0v5-2a2 2 0 0 1 4 0v3-1a2 2 0 0 1 4 0v4c0 4-2 6-6 6h-4l-7-6a2 2 0 0 1 2-3z"/>';
const shield = '<path d="M12 2c3 2 6 3 9 3v6c0 5-4 9-9 11-5-2-9-6-9-11V5c3 0 6-1 9-3Z"/>';
const icons = {
    duplex,
    duplex_rapid: cartridge(9, 9, .72) + cartridge(17, 13, .72) + '<path d="m3 18 3-3m1 7 4-4"/>',
    aim: reticle,
    unaimed: cartridge(12, 12),
    rapid: cartridge(15, 10) + wind,
    aimed: '<circle cx="13" cy="11" r="7"/><path d="M13 1v4m0 12v4M3 11h4m12 0h4"/>' + cartridge(13, 11, .52),
    burst: cartridge(8, 17, .7) + cartridge(13, 12, .7) + cartridge(18, 7, .7) + '<path d="m2 13 4-4m-3 0 3-3m9 16 4-4"/>',
    suppression: cartridge(5, 5, .55, 90) + cartridge(12, 8.5, .55, 90)
        + cartridge(19, 12, .55, 90) + cartridge(12, 15.5, .55, 90) + cartridge(5, 19, .55, 90),
    area: '<path d="M3 8V3h5m8 0h5v5m0 8v5h-5m-8 0H3v-5M8 8l1 1m6 6 1 1m0-8-1 1m-6 6-1 1"/><circle cx="12" cy="12" r="1.5"/>',
    cycle: '<path d="M3 11h18M7 7l-4 4 4 4m10-8 4 4-4 4M9 18h6"/>',
    launcher: '<path d="m6 15 8-8c3-3 7-4 8-5-1 1-2 5-5 8l-8 8zM5 15l4 4m-4-1-3 3m2 1 3-3"/>',
    unarmed: '<path d="M4 21v-5l-2-3V9a2 2 0 0 1 4 0V6a2 2 0 0 1 4 0V5a2 2 0 0 1 4 0v1a2 2 0 0 1 4 0v4a2 2 0 0 1 4 0v4l-4 4v3zM6 9v3m4-5v4m4-5v5"/>',
    thrust: blade,
    slash: blade + '<path d="M2 9c2-4 5-6 8-7m2 20c4-1 7-3 9-7"/>',
    rip: blade + '<path d="M4 10c3-5 7-8 12-8m1 20 5-5m-4 0h4v4"/>',
    crush: hammer,
    circular: '<path d="M22 14a10 10 0 1 1-4-10m0-3v4h-4"/>' + '<path d="m8 16 8-8m-9 5 4 4"/>',
    throw: '<path d="M3 20c2-8 8-13 17-14m-4-3 4 3-3 4M2 14l6-6m-5 1 4 4"/>',
    swing: '<path d="M3 18A15 15 0 0 1 18 3m-4-1 4 1-1 4m-8 9 11-8 2 3-11 8-3 1z"/>',
    block: shield + '<path d="m8 12 3 3 5-6"/>',
    disarm: '<path d="M3 18h7m-7 4h7m4-6 6-9 1-4-4 2-7 9m1 3-4-4M8 8H2m3-3L2 8l3 3"/>',
    shove: '<path d="M2 8h8m-8 4h12m-12 4h8m5-9 5 5-5 5m7-13v16"/>',
    grapple: grab,
    escape: '<path d="m5 9 3-3 4 4m-8 0 5 5m7 0-3 3-4-4m12 0-5-5m1-6 4 4m0-4v4h-4M3 17l4 4m-4-4v4h4"/>',
    desperate: '<path d="M13 2 5 13h6l-1 9 9-12h-6z"/>' + '<path d="M3 5 5 8m14 8 2 3"/>',
    strengthen: grab + '<path d="M4 3v6M1 6h6"/>',
    live_shield: '<circle cx="7" cy="5" r="2"/><path d="M2 20V13a5 5 0 0 1 5-5m3 5a15 15 0 0 0 6-3c2 2 4 3 6 3v2c0 3-2 6-6 7-4-1-6-4-6-7Z"/>',
    choke: '<circle cx="12" cy="6" r="4"/><path d="M3 11h18M7 8l-3 3 3 3m10-6 3 3-3 3M5 22v-3c1-2 3-3 7-3s6 1 7 3v3"/>',
    hold: '<path d="m3 19 5-5 4 1 5-7 4 3-7 9H9l-3 3M5 5l4 3-3 3 4 2"/>',
    release: '<path d="M9 21 3 13a2 2 0 0 1 3-2l3 3V7a1 1 0 0 1 2 0v4-6a1 1 0 0 1 2 0v6-4a1 1 0 0 1 2 0v5-3a1 1 0 0 1 2 0v6a6 6 0 0 1-6 6zM20 4l2-2m-1 7h3"/>',
};

export function combatActionIcon(key, aimed = false) {
    const glyph = icons[key];
    if (!glyph) return '';
    const art = aimed
        ? `<g transform="translate(0 7) scale(.71)">${glyph}</g><g transform="translate(12 0) scale(.46)">${reticle}</g>`
        : glyph;
    return `<svg class="combat-action-icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24"
        fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${art}</svg>`;
}

export function meleeAttackIcon(attackType, aimed = false) {
    const attack = String(attackType).toLowerCase();
    const key = {колющий: 'thrust', режущий: 'slash', вспарывающий: 'rip',
        круговой: 'circular', дробящий: 'crush', unarmed: 'unarmed', firearm_butt: 'crush', bayonet: 'thrust'}[attack];
    return combatActionIcon(key || 'crush', aimed);
}

export function firearmShotIcon(mode, shots) {
    if (shots !== 2) return combatActionIcon(mode);
    return combatActionIcon(mode === 'rapid' ? 'duplex_rapid' : 'duplex', mode === 'aimed');
}
