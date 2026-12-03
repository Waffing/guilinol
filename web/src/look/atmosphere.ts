import * as THREE from 'three'
import {look} from './config'
import {atmo, env} from './time'

// Layered aerial perspective (M1) driven by time-of-day uniforms (M3): exponential distance fog,
// analytic height fog integrated along the view ray (so 晨雾 pools in the valleys and peaks rise out
// of it), colour walking from near haze → far 石青 blue → sky horizon. Fog is applied after tone
// mapping + sRGB encode, so atmo colours are uploaded in display space (time.ts).
export function installAtmosphere() {
  const chunk = THREE.ShaderChunk
  chunk.fog_pars_vertex = `#ifdef USE_FOG\nvarying float vFogDepth;\nvarying vec3 vFogWorld;\n#endif`
  chunk.fog_vertex = `#ifdef USE_FOG\nvFogDepth = - mvPosition.z;\nmat4 fogModel = modelMatrix;\n#ifdef USE_BATCHING\nfogModel = fogModel * batchingMatrix;\n#endif\n#ifdef USE_INSTANCING\nfogModel = fogModel * instanceMatrix;\n#endif\nvFogWorld = (fogModel * vec4(transformed, 1.0)).xyz;\n#endif`
  chunk.fog_pars_fragment = `#ifdef USE_FOG
    uniform vec3 fogColor; varying float vFogDepth; varying vec3 vFogWorld;
    uniform vec3 uHazeNear; uniform vec3 uHazeFar; uniform vec3 uHorizon; uniform vec4 uFog; uniform vec4 uFogBands; uniform vec2 uGrade;
    float fogLayer(float y) { return exp(-max(y - uFog.z, 0.0) / uFog.w); }
  #endif`
  chunk.fog_fragment = `#ifdef USE_FOG
    // Phase 2 street grade (saturation, contrast) in display space, before the air washes it out.
    { float gradeL = dot(gl_FragColor.rgb, vec3(.2126, .7152, .0722));
      gl_FragColor.rgb = clamp((mix(vec3(gradeL), gl_FragColor.rgb, uGrade.x) - .5) * uGrade.y + .5, 0., 1.); }
    float fogDist = length(vFogWorld - cameraPosition);
    float fogDy = vFogWorld.y - cameraPosition.y;
    float fogValley = abs(fogDy) < 1.0 ? fogLayer(0.5 * (vFogWorld.y + cameraPosition.y))
      : clamp(uFog.w * (fogLayer(cameraPosition.y) - fogLayer(vFogWorld.y)) / fogDy, 0.0, 1.0);
    float fogLow = 0.5 * (vFogWorld.y + cameraPosition.y) - uFog.z;
    float fogDensity2 = (1.0 + uFog.y * fogValley) * exp(-max(fogLow, 0.0) / ${look.airScaleHeight.toFixed(1)});
    float fogFactor = 1.0 - exp(-fogDist * fogDensity2 / uFog.x);
    vec3 fogTint = mix(uHazeNear, uHazeFar, smoothstep(uFogBands.x, uFogBands.y, fogDist));
    float fogEdge = smoothstep(uFogBands.z, uFogBands.w, fogDist);
    fogTint = mix(fogTint, uHorizon, fogEdge);
    gl_FragColor.rgb = mix(gl_FragColor.rgb, fogTint, max(fogFactor, fogEdge));
  #endif`
  // Every built-in material shares the same atmo uniform objects, so one update per frame retints the world.
  THREE.Material.prototype.onBeforeCompile = function(shader) { shareAtmosphere(shader) }
}
export function shareAtmosphere(shader:{uniforms:Record<string,THREE.IUniform>}) { Object.assign(shader.uniforms,atmo) }

export function sky() {
  const uniforms = {zenith:{value:env.zenith},horizon:{value:env.horizon},glow:{value:env.glow},
    cloudLit:{value:env.cloudLit},cloudShade:{value:env.cloudShade},sunUp:{value:0},cover:{value:0},
    uSun:atmo.uSun,uNight:atmo.uNight,uTime:atmo.uTime}
  const material = new THREE.ShaderMaterial({
    side:THREE.BackSide, depthWrite:false, depthFunc:THREE.LessEqualDepth, fog:false, toneMapped:false, uniforms,
    vertexShader:`varying vec3 vDir; void main(){ vDir = normalize(position); vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position = p.xyww; }`,
    fragmentShader:`uniform vec3 zenith, horizon, glow, cloudLit, cloudShade, uSun; uniform float sunUp, cover, uNight, uTime; varying vec3 vDir;
      float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
        return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y); }
      float fbm(vec2 p){ float s = 0.0, a = 0.5; for(int i = 0; i < 5; i++){ s += a*noise(p); p = p*2.03 + 7.1; a *= 0.5; } return s; }
      vec3 hash3(vec3 p){ p = fract(p * vec3(.1031, .1030, .0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
      // One star per occupied cell of a cube-mapped grid, drawn as a round point a fixed number of pixels wide.
      // \`grid\` = cells per face, \`fill\` = chance a cell holds a star, \`slope\` = how strongly faint stars outnumber bright ones.
      vec3 starLayer(vec3 dir, float px, float grid, float fill, float slope, float low){
        vec3 a = abs(dir); vec3 f = a.x > a.y && a.x > a.z ? vec3(dir.yz / a.x, sign(dir.x)) : a.y > a.z ? vec3(dir.xz / a.y, 3.0 * sign(dir.y)) : vec3(dir.xy / a.z, 5.0 * sign(dir.z));
        vec2 g = (atan(f.xy) * 1.2732395 + 1.0) * 0.5 * grid, cell = floor(g);   // atan evens out the cube-face stretch
        vec3 r = hash3(vec3(cell + 1.0, f.z + grid + 6.0));
        if (r.x > fill) return vec3(0.0);
        vec3 q = hash3(vec3(cell + 91.0, f.z + grid + 17.0));
        float cellAngle = 1.5707963 / grid;
        float mag = pow(q.x, slope);
        // Radius in pixels, capped so the point never reaches the cell edge.
        float size = min(px * (0.62 + 0.75 * mag), cellAngle * 0.1);
        // Back to a direction, so the point is round wherever it sits on the cube.
        vec2 at = tan(((cell + 0.25 + 0.5 * r.yz) / grid * 2.0 - 1.0) * 0.7853982);
        float face = abs(f.z), side = sign(f.z);
        vec3 star = normalize(face < 2.0 ? vec3(side, at) : face < 4.0 ? vec3(at.x, side, at.y) : vec3(at, side));
        float d = length(dir - star) / size;
        float twinkle = 1.0 - (0.12 + 0.4 * low) * (0.5 + 0.5 * sin(uTime * (1.2 + 3.0 * q.y) + q.z * 40.0));
        // Dusk: the bright ones come out first.
        float out1 = smoothstep(0.75 - 0.75 * mag, 1.0 - 0.6 * mag, uNight);
        vec3 tint = q.z < 0.2 ? vec3(1.0, 0.80, 0.62) : q.z < 0.5 ? vec3(1.0, 0.95, 0.87) : vec3(0.80, 0.88, 1.0);
        return tint * exp(-d * d) * (0.05 + 0.95 * mag) * twinkle * out1;
      }
      vec3 nightSky(vec3 dir, float toward){
        float px = max(0.5 * (length(dFdx(dir)) + length(dFdy(dir))), 1e-5);
        float low = 1.0 - smoothstep(0.05, 0.5, dir.y);
        // Tilted Milky Way: uneven, very faint, with more small stars inside it.
        float across = dot(dir, normalize(vec3(0.62, 0.42, -0.66)));
        float band = exp(-across * across * 22.0);
        float cloudy = band > 0.02 ? band * smoothstep(0.3, 0.8, fbm(dir.xz * 3.2 + dir.y * 2.1)) : 0.0;
        vec3 s = starLayer(dir, px, 15.0, 0.34, 4.5, low) * 1.15;
        s += starLayer(dir, px, 52.0, 0.16 + 0.34 * cloudy, 2.0, low) * 0.34;
        s += vec3(0.50, 0.56, 0.72) * cloudy * 0.012 * smoothstep(0.6, 1.0, uNight);
        // Haze and city light swallow stars near the horizon; moonlight washes them out around the moon.
        return s * smoothstep(0.03, 0.42, dir.y) * (1.0 - 0.85 * smoothstep(0.95, 0.999, toward)) * uNight;
      }
      void main(){
        vec3 dir = normalize(vDir);
        float up = clamp(dir.y, 0.0, 1.0);
        vec3 col = mix(horizon, zenith, 1.0 - pow(1.0 - up, 3.2));   // finite slope at the horizon: no seam
        float toward = max(dot(dir, uSun), 0.0);
        float lift = smoothstep(-0.01, 0.1, dir.y);   // at the horizon the sky must equal the fog's horizon colour
        col = mix(col, glow, pow(toward, 6.0) * 0.5 * (1.0 - up * 0.6) * lift);
        // Stars and moon at night; sun disc by day.
        if (uNight > 0.01 && dir.y > 0.0) col += nightSky(dir, toward);
        float disc = smoothstep(0.9993, 0.9997, toward);
        col += mix(vec3(1.0, 0.93, 0.8) * 1.6 * sunUp, vec3(0.8, 0.86, 0.95) * uNight, uNight) * disc;
        col += vec3(0.5, 0.56, 0.7) * pow(toward, 400.0) * uNight * 0.5;
        // Soft drifting clouds on a dome plane: lit on the sun side, flattened toward the horizon.
        if (dir.y > 0.0) {
          vec2 p = dir.xz / (dir.y + 0.12) * 1.6 + vec2(uTime * 0.004, uTime * 0.0015);
          float shape = fbm(p) + 0.18 * fbm(p * 3.1 - uTime * 0.006);
          float mask = smoothstep(1.02 - cover, 1.32 - cover * 0.6, shape) * smoothstep(0.03, 0.3, dir.y);
          vec3 cloud = mix(cloudShade, cloudLit, clamp(0.35 + 0.65 * pow(toward, 3.0) + (shape - 0.6), 0.0, 1.0));
          col = mix(col, cloud, mask * 0.88);
        }
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }`,
  })
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(9000,32,16),material)
  mesh.frustumCulled=false; mesh.renderOrder=1
  // Re-centre on whichever camera is rendering (main or water mirror) and refresh the matrix now —
  // matrixWorld was computed before this pass started.
  mesh.onBeforeRender=(_r,_s,camera)=>{mesh.position.copy(camera.position);mesh.updateMatrixWorld()}
  // coverScale: 3D 云场开启时调低圆顶上的 2D fbm 假云，避免两套云叠加糊成一片（IDOK-真实世界）。
  return Object.assign(mesh,{update(coverScale = 1){uniforms.sunUp.value=env.sunUp;uniforms.cover.value=env.clouds*coverScale}})
}

export function outerGround(extent:[number,number,number,number]) {
  const [left,top,width,depth] = extent
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(40000,40000).rotateX(-Math.PI/2),
    new THREE.MeshLambertMaterial({color:look.outerGround}))
  plane.position.set(left+width/2,look.outerGroundY,top+depth/2)
  return plane
}
