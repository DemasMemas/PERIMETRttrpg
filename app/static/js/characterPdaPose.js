import { MathUtils, Quaternion, Vector3 } from 'three';
import { rotateJoint } from './characterFootIK.js';

export function createPdaTap(model, skeleton, rightWrist, gloves) {
    const { bones, boneInverses } = skeleton;
    const find = name => bones.find(bone => bone.name.replace('.', '') === name);
    const wrist = find('WristL'), forearm = wrist?.parent, upperArm = forearm?.parent;
    const tip = find('Index4L');
    const head = find('Head');
    const device = model.getObjectByName('gear_device_pda_hand');
    const screen = device?.children.find(child => child.material?.name === 'device_pda_hand_emitter');
    if (!tip || !upperArm || !screen) return null;

    screen.geometry.computeBoundingBox();
    const bounds = screen.geometry.boundingBox;
    const rightInverse = boneInverses[bones.indexOf(rightWrist)];
    const screenPoint = bounds.getCenter(new Vector3()).setY(bounds.min.y)
        .applyMatrix4(screen.bindMatrix).applyMatrix4(rightInverse);
    const screenNormal = new Vector3(0, -1, 0).transformDirection(rightInverse);
    const wristInverse = boneInverses[bones.indexOf(wrist)];
    const index = bones.indexOf(tip);
    const fingertip = new Map();
    const handSurface = (gloves && model.getObjectByName('gear_' + gloves)) || model.getObjectByName('base_hands');
    handSurface?.traverse(mesh => {
        if (!mesh.isSkinnedMesh) return;
        const joint = mesh.skeleton.bones.indexOf(tip);
        const { position, skinIndex } = mesh.geometry.attributes;
        const toWrist = wristInverse.clone().multiply(mesh.bindMatrix);
        for (let i = 0; i < position.count; i++) {
            if (skinIndex.getX(i) !== joint) continue;
            const point = new Vector3().fromBufferAttribute(position, i).applyMatrix4(toWrist);
            fingertip.set(point.toArray().join(), point);
        }
    });
    if (!fingertip.size) return null;
    const indexTip = new Vector3().setFromMatrixPosition(boneInverses[index].clone().invert()).applyMatrix4(wristInverse);
    const palmNormal = new Vector3(0, -1, 0).transformDirection(wristInverse);
    const pinkySide = new Vector3(0, 0, -1).transformDirection(wristInverse);
    const relaxedCurl = {
        Middle: [0, -.05, .24, .32],
        Ring: [0, .04, .32, .39],
        Pinky: [0, .10, .35, .42],
    };
    const fingers = bones.flatMap((bone, index) => {
        const finger = /^(Index|Middle|Ring|Pinky)([1-4])\.?L$/.exec(bone.name);
        if (!finger) return [];
        const inverse = boneInverses[index];
        const bindRotation = new Quaternion().setFromRotationMatrix(
            inverse.clone().invert().premultiply(boneInverses[bones.indexOf(bone.parent)]));
        const curl = new Vector3(0, 0, -1).transformDirection(inverse);
        if (finger[1] !== 'Index') {
            bindRotation.multiply(new Quaternion().setFromAxisAngle(curl, relaxedCurl[finger[1]][Number(finger[2]) - 1]));
        }
        return [{ bone, bindRotation, curl, tapping: finger[1] === 'Index' && finger[2] === '2',
            saved: bone.quaternion.clone() }];
    });
    const joints = [upperArm, forearm, wrist, head].filter(Boolean).map(bone => ({ bone, saved: bone.quaternion.clone() }));
    const headInverse = head && boneInverses[bones.indexOf(head)];
    return {
        wrist, forearm, upperArm, rightWrist, screenPoint, screenNormal, fingers, joints, head,
        headForward: headInverse && new Vector3(0, 0, 1).transformDirection(headInverse),
        eyes: headInverse && new Vector3(0, 1.72, .135).applyMatrix4(headInverse),
        indexTip, palmNormal, pinkySide, fingertip: [...fingertip.values()], blend: 0, applied: false,
        shoulder: new Vector3(), elbow: new Vector3(), hand: new Vector3(), target: new Vector3(),
        axis: new Vector3(), bend: new Vector3(), from: new Vector3(), to: new Vector3(), normal: new Vector3(),
        world: new Quaternion(), desired: new Quaternion(), rotation: new Quaternion(),
    };
}

export function restorePdaTap(tap) {
    if (!tap?.applied) return;
    for (const { bone, saved } of tap.joints) bone.quaternion.copy(saved);
    for (const { bone, saved } of tap.fingers) bone.quaternion.copy(saved);
    tap.applied = false;
}

export function applyPdaTap(model, tap, timeMs, delta, active) {
    if (!tap) return false;
    tap.blend = MathUtils.clamp(tap.blend + (active ? 1 : -1) * Math.min(delta, .1) / .24, 0, 1);
    if (!tap.blend) return false;
    const { wrist, forearm, upperArm, rightWrist, screenPoint, screenNormal, fingers, joints, head, headForward, eyes,
        indexTip, palmNormal, pinkySide, fingertip,
        shoulder, elbow, hand, target, axis, bend, from, to, normal, world, desired, rotation } = tap;
    const pose = model.userData.characterAppearancePose;
    const prone = pose === 'prone';
    const phase = (timeMs % 1160) / 1160;
    const press = MathUtils.smoothstep(phase, .26, .44) * (1 - MathUtils.smoothstep(phase, .49, .71));
    rightWrist.getWorldQuaternion(rotation);
    normal.copy(screenNormal).applyQuaternion(rotation);
    rightWrist.localToWorld(target.copy(screenPoint)).addScaledVector(normal, .0018);

    // Указательный палец приходит к экрану со стороны свободной руки.
    model.getWorldQuaternion(world);
    axis.set(-1, 0, .22).applyQuaternion(world).projectOnPlane(normal).normalize();
    target.addScaledVector(axis, -.013);
    axis.addScaledVector(normal, -.40).normalize();
    wrist.getWorldQuaternion(desired);
    from.copy(indexTip).normalize().applyQuaternion(desired);
    desired.premultiply(rotation.setFromUnitVectors(from, axis));
    from.copy(palmNormal).applyQuaternion(desired).projectOnPlane(axis).normalize();
    to.copy(normal).negate().projectOnPlane(axis).normalize();
    const roll = Math.atan2(bend.crossVectors(from, to).dot(axis), from.dot(to));
    desired.premultiply(rotation.setFromAxisAngle(axis, roll));
    // Приподнимаем край кисти с мизинцем, чтобы свободные пальцы шли над удерживающей рукой.
    from.copy(pinkySide).applyQuaternion(desired);
    const tilt = Math.sign(bend.crossVectors(axis, from).dot(normal)) * .66;
    desired.premultiply(rotation.setFromAxisAngle(axis, tilt));
    // К экрану привязываем поверхность подушечки, а не начало последней фаланги.
    wrist.getWorldScale(to);
    let closest = Infinity;
    for (const point of fingertip) {
        from.copy(point).multiply(to).applyQuaternion(desired);
        const height = from.dot(normal);
        if (height >= closest) continue;
        closest = height;
        hand.copy(from);
    }
    target.sub(hand);

    upperArm.getWorldPosition(shoulder);
    forearm.getWorldPosition(elbow);
    wrist.getWorldPosition(hand);
    const upperLength = shoulder.distanceTo(elbow), foreLength = elbow.distanceTo(hand);
    axis.subVectors(target, shoulder);
    const reach = axis.length();
    if (reach < .001 || Math.min(upperLength, foreLength) < .003) return false;
    axis.divideScalar(reach);
    const length = MathUtils.clamp(reach, Math.abs(upperLength - foreLength) + .002, upperLength + foreLength - .002);
    const along = (upperLength ** 2 - foreLength ** 2 + length ** 2) / (2 * length);
    bend.set(.8, prone ? -.28 : -.85, -.12).applyQuaternion(world).projectOnPlane(axis).normalize();
    to.copy(shoulder).addScaledVector(axis, along)
        .addScaledVector(bend, Math.sqrt(Math.max(0, upperLength ** 2 - along ** 2)));

    for (const { bone, saved } of joints) saved.copy(bone.quaternion);
    rotateJoint(upperArm, from.subVectors(elbow, shoulder), to.sub(shoulder));
    forearm.getWorldPosition(elbow);
    wrist.getWorldPosition(hand);
    rotateJoint(forearm, from.subVectors(hand, elbow), to.copy(shoulder).addScaledVector(axis, length).sub(elbow));
    wrist.quaternion.copy(forearm.getWorldQuaternion(rotation).invert().multiply(desired));
    if (head) {
        // Нам нужен взгляд от глаз к центру дисплея. При повороте глаза смещаются вместе с головой.
        rightWrist.localToWorld(target.copy(screenPoint));
        head.parent.getWorldQuaternion(world).invert();
        for (let step = 0; step < 3; step++) {
            head.localToWorld(to.copy(eyes));
            to.subVectors(target, to).normalize().applyQuaternion(world);
            from.copy(headForward).applyQuaternion(head.quaternion);
            head.quaternion.premultiply(rotation.setFromUnitVectors(from, to));
        }
    }
    for (const { bone, saved } of joints) bone.quaternion.slerp(saved, 1 - tap.blend);
    for (const { bone, bindRotation, curl, tapping, saved } of fingers) {
        saved.copy(bone.quaternion);
        bone.quaternion.copy(bindRotation);
        if (tapping) bone.quaternion.multiply(rotation.setFromAxisAngle(curl, -.28 * (1 - press)));
        bone.quaternion.slerp(saved, 1 - tap.blend);
    }
    tap.applied = true;
    return true;
}
