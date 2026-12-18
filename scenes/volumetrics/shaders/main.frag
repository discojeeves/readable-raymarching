#version 300 es
precision highp float;

#define PI 3.14159265358979
// From vertex shader
in vec2 vUv;
out vec4 fragColor;

// ─── Uniforms ──────────────────────────────────────────────────────────── ✣ ─

uniform vec3 u_matColors[8];
uniform float u_matRoughness[8];
uniform vec3 u_clearColor;

uniform float u_hitThresh;
uniform float u_maxDist;
uniform int u_maxSteps;

uniform float u_volStepSize; 
uniform float u_volDensity;
uniform float u_valueNoiseScale;
uniform float u_valueNoiseStrength;

uniform float u_distanceFogDensity;
uniform vec3 u_distanceFogColor;

uniform vec3 u_camPos;
uniform mat4 u_camToWorldMat;
uniform mat4 u_camInvProjMat;

uniform vec3 u_lightDir;
uniform vec3 u_lightColor;

uniform float u_diffIntensity;
uniform float u_ambientIntensity;

uniform float u_time;

uniform float u_devSphereRadius;


// ─── Structs ───────────────────────────────────────────────────────────── ✣ ─

// Carries distance + material data through the scene
struct surface {
    float sdf;
    vec3  color;
    float roughness;
    float isMetal; 
};

struct baseLight {
    vec3 color;
    float diffuseIntensity; 
    float ambientIntensity; 
};


/* === Signed Distance Functions =========================================== ✣ ─
  An SDF ("signed distance function") answers one question: how far is this
  point from the shape's surface? Positive = outside, negative = inside,
  zero = exactly on the surface.

  Every shape here is centered at the origin. To move a shape, move the point
  the opposite way before passing it in: sdSphere(pos - spherePos, 1.0).

  Most of these formulas come from Inigo Quilez's catalog:
  https://iquilezles.org/articles/distfunctions/
*/
float sdSphere( vec3 pos, float radius ) {
    return length(pos) - radius;
}

float sdBox( vec3 pos, vec3 halfSize) {
    //exploiting the box's symmetry across all axes lets us only do the math for the positive x, y, z
    vec3 edgeDist = abs(pos) - halfSize;
    float outsideDistance = length(max(edgeDist, 0.0));
    float insideDistance = min(max(edgeDist.x, max(edgeDist.y, edgeDist.z)), 0.0);
    return outsideDistance + insideDistance;
}

// A donut lying flat in the xz-plane.
float sdTorus( vec3 pos, float ringRadius, float tubeRadius ) {
    // Flatten to 2D (sideways distance from the ring, height); then it's just a circle.
    vec2 offsetFromRing = vec2(length(pos.xz) - ringRadius, pos.y);
    return length(offsetFromRing) - tubeRadius;
}

// Square-based pyramid, base 1 unit wide, sitting on y = 0.
// Copied from Inigo Quilez with the original variable names; derivation is on his site.
float sdPyramid( vec3 pos, float height ) {
    float m2 = height*height + 0.25;   // squared slant length of a face (0.5 = half the base)

    // Fold onto one face: mirror into one quarter, then swap so x >= z.
    pos.xz = abs(pos.xz);
    pos.xz = (pos.z > pos.x) ? pos.zx : pos.xz;
    pos.xz -= 0.5;

    vec3 q = vec3( pos.z, height*pos.y - 0.5*pos.x, height*pos.x + 0.5*pos.y );
    float s = max(-q.x, 0.0);
    float t = clamp((q.y - 0.5*pos.z) / (m2 + 0.25), 0.0, 1.0);
    float a = m2*(q.x + s)*(q.x + s) + q.y*q.y;
    float b = m2*(q.x + 0.5*t)*(q.x + 0.5*t) + (q.y - m2*t)*(q.y - m2*t);
    float d2 = min(q.y, -q.x*m2 - q.y*0.5) > 0.0 ? 0.0 : min(a, b);

    return sqrt((d2 + q.z*q.z) / m2) * sign(max(q.z, -pos.y));
}

// A chain link: a torus stretched along y by 2 * halfLength.
float sdLink( vec3 pos, float halfLength, float ringRadius, float tubeRadius ) {
    // Collapse the straight middle section onto y = 0; then it's an upright torus.
    vec3 collapsed = vec3(pos.x, max(abs(pos.y) - halfLength, 0.0), pos.z);
    vec2 offsetFromRing = vec2(length(collapsed.xy) - ringRadius, collapsed.z);
    return length(offsetFromRing) - tubeRadius;
}

// Infinite flat plane facing `normal` (must be length 1), shifted by `offset`.
// normal = up, offset = 1.5 puts the floor at y = -1.5.
float sdPlane( vec3 pos, vec3 normal, float offset ) {
    return dot(pos, normal) + offset;
}

// Every point within `radius` of the line segment from startPos to endPos.
float sdCapsule( vec3 pos, vec3 startPos, vec3 endPos, float radius ) {
    vec3 segment    = endPos - startPos;
    vec3 startToPos = pos - startPos;
    // Where the closest point on the segment is: 0 = start, 1 = end.
    float along = clamp(dot(startToPos, segment) / dot(segment, segment), 0.0, 1.0);
    vec3 closestPoint = startPos + segment * along;
    return length(pos - closestPoint) - radius;
}


/* ─── Operators ──────────────────────────────────────────────────── ✣ ─
    union` is a reserved word in GLSL, hence the `op` prefix.
*/
// Union keeps the closer surface; intersect keeps the farther one.
float opUnion    ( float distA, float distB ) { return min(distA, distB); }
float opIntersect( float distA, float distB ) { return max(distA, distB); }

// Negating flips the cutter inside-out; max keeps what's inside base AND outside cutter.
float opSubtract( float cutterDist, float baseDist ) { return max(-cutterDist, baseDist); }

// Smooth versions blend wherever the two surfaces are within `smoothness` of each other.
float opSmoothUnion( float distA, float distB, float smoothness ) {
    // 0 = all B, 1 = all A, 0.5 right on the seam.
    float blend = clamp(0.5 + 0.5 * (distB - distA) / smoothness, 0.0, 1.0);
    // A bump that peaks on the seam; subtracting it fills in the crease.
    float bump = smoothness * blend * (1.0 - blend);
    return mix(distB, distA, blend) - bump;
}

float opSmoothSubtract( float cutterDist, float baseDist, float smoothness ) {
    float blend = clamp(0.5 - 0.5 * (baseDist + cutterDist) / smoothness, 0.0, 1.0);
    float bump = smoothness * blend * (1.0 - blend);
    return mix(baseDist, -cutterDist, blend) + bump;
}

float opSmoothIntersect( float distA, float distB, float smoothness ) {
    float blend = clamp(0.5 - 0.5 * (distB - distA) / smoothness, 0.0, 1.0);
    float bump = smoothness * blend * (1.0 - blend);
    return mix(distB, distA, blend) + bump;
}


/* ─── Operators (with materials) ─────────────────────────────────── ✣ ─
    Same operators, but the material comes along. Smooth joins blend materials too.
*/
surface opUnion( surface a, surface b ) {
    if (a.sdf < b.sdf) {
        return a;
    } else {
        return b;
    }
}

// The freshly cut faces take the cutter's material.
surface opSubtract( surface cutter, surface base ) {
    if (-cutter.sdf > base.sdf) {
        surface result = cutter;
        result.sdf = -cutter.sdf;
        return result;
    } else {
        return base;
    }
}

surface opSmoothUnion( surface a, surface b, float smoothness ) {
    float blend = clamp(0.5 + 0.5 * (b.sdf - a.sdf) / smoothness, 0.0, 1.0);
    float bump = smoothness * blend * (1.0 - blend);
    surface result;
    result.sdf       = mix(b.sdf,       a.sdf,       blend) - bump;
    result.color     = mix(b.color,     a.color,     blend);
    result.roughness = mix(b.roughness, a.roughness, blend);
    result.isMetal   = mix(b.isMetal,   a.isMetal,   blend);
    return result;
}

/* ─── Rotation Helpers ──────────────────────────────────────────────────── ✣ ─
    pos.xz *= rotate2D(angle) spins a shape around the y-axis (pos.xy: z-axis, etc).
*/
mat2 rotate2D( float angleRadians ) {
    float sinAngle = sin(angleRadians);
    float cosAngle = cos(angleRadians);
    return mat2(cosAngle, -sinAngle, sinAngle, cosAngle);
}

mat2 rotate2DDegrees( float angleDegrees ) {
    return rotate2D(radians(angleDegrees));
}

// ─── Scene ─────────────────────────────────────────────────────────────── ✣ ─

surface ground( vec3 pos ) {
    surface ground;
    ground.sdf       = sdPlane(pos, vec3(0.0, 1.0, 0.0), 1.5);
    ground.color     = u_matColors[0];
    ground.roughness = u_matRoughness[0];
    ground.isMetal   = 0.0;
    return ground;
}

surface sphere( vec3 pos ) {
    surface sphere;
    sphere.sdf       = sdSphere(pos, 1.0);
    sphere.color     = u_matColors[1];
    sphere.roughness = u_matRoughness[1];
    sphere.isMetal   = 0.0;
    return sphere;
}

surface map( vec3 pos ) {
    return ground(pos);
    // return opUnion(ground(pos), sphere(pos));
}


// ─── Noise Functions ───────────────────────────────────────────────────── ✣ 

//David Hoskins "Hash without Sine" 
//https://www.shadertoy.com/view/4djSRW
float hash(vec3 p3)
{
	p3  = fract(p3 * .1031);
    p3 += dot(p3, p3.zyx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

float valueNoise(vec3 pos){
    vec3 cell = floor(pos);
    vec3 f = fract(pos);
    //smooth out so cell edges don't show up as creases
    vec3 blend = smoothstep(0.0, 1.0, f);

    //corner x, y, z offset
    float c000 = hash(cell);
    float c100 = hash(cell + vec3(1.0, 0.0, 0.0));


    float c010 = hash(cell + vec3(0.0, 1.0, 0.0));
    float c110 = hash(cell + vec3(1.0, 1.0, 0.0));


    float c001 = hash(cell + vec3(0.0, 0.0, 1.0));
    float c101 = hash(cell + vec3(1.0, 0.0, 1.0));


    float c011 = hash(cell + vec3(0.0, 1.0, 1.0));
    float c111 = hash(cell + vec3(1.0, 1.0, 1.0));

    //noise w/ x blended, y offset, z offset
    float nx00 = mix(c000, c100, blend.x);
    float nx10 = mix(c010, c110, blend.x);

    float nx01 = mix(c001, c101, blend.x);
    float nx11 = mix(c011, c111, blend.x);

    float nxy0 = mix(nx00, nx10, blend.y);
    float nxy1 = mix(nx01, nx11, blend.y);
    
    float nxyz = mix(nxy0, nxy1, blend.z);

    return nxyz;


}





// ─── Volumetrics ───────────────────────────────────────────────────────── ✣ ─

//return density of the volume at point pos

float volumeDensity(vec3 pos) {
    float ballDensity = -sdSphere(pos, u_devSphereRadius) / u_devSphereRadius;
    return ballDensity - valueNoise(pos * u_valueNoiseScale) * u_valueNoiseStrength;
}

vec2 intersectBoundingSphere(vec3 rayOrigin, vec3 rayDir, vec3 boundingCenter, float boundingRadius) {
    //how far along the ray it passes closest to the bounding sphere's center
    float along = dot(boundingCenter - rayOrigin, rayDir);
    float camToBoundCenter = length(boundingCenter - rayOrigin);

    float closestDistSqr = max(camToBoundCenter * camToBoundCenter - along * along, 0.0);
    if (closestDistSqr > boundingRadius * boundingRadius) {
        return vec2(1.0, 0.0); //this will fail the volStart >= volEnd test in volumeMarch
    }
    float halfChord = sqrt((boundingRadius * boundingRadius) - (closestDistSqr));
    float entryDist = along - halfChord;
    float exitDist = along + halfChord;

    
    return vec2 (entryDist, exitDist); 
}

vec4 volumeMarch(vec3 rayOrigin, vec3 rayDir, float hitDist, out float volStart, out float volEnd) {
    const int MAX_VOL_STEPS = 512;
    float transmittance = 1.0; // amount of light that comes thru the volume from behind it (1.0 is all)

    vec3 volumeLight = vec3(0.0); //light that the volume adds

    vec2 volInterval = intersectBoundingSphere(rayOrigin, rayDir, vec3(0.0), u_devSphereRadius);
    volStart = max(volInterval.x, 0.0);
    volEnd = min(volInterval.y, hitDist);

    //triggers if the ray misses the volume, see intersectBoundingSphere()
    if (volStart >= volEnd) {
        volStart = volEnd = hitDist;
        return vec4(vec3(0.0), 1.0);
    }
    float depth = volStart;
    for(int i = 0; i < MAX_VOL_STEPS; i++) {
            if (depth >= volEnd) break;
            vec3 pos = rayOrigin + rayDir * depth;
            float density = volumeDensity(pos);

            if (density > 0.0) {
                float sliceTransmittance = exp(-density * u_volDensity * u_volStepSize);
                vec3 volumeColor = vec3(mix(vec3(1.0), vec3(0.0), density));
                volumeLight += transmittance * (1.0 - sliceTransmittance) * volumeColor;
                transmittance *= sliceTransmittance;
            }
            depth += u_volStepSize;
        }
    return vec4(volumeLight, transmittance);
}

vec4 fogLayer(float len) {
    float transmittance = exp(-u_distanceFogDensity * len);
    vec3 fogLight = u_distanceFogColor * (1.0 - transmittance);
    return vec4(fogLight, transmittance);
}

// ─── Ray Stuff ─────────────────────────────────────────────────────────── ✣ ─

float surfaceMarch( vec3 rayOrigin, vec3 rayDir ) {
    float t = 0.0;
    for (int i = 0; i < u_maxSteps; ++i) {
        vec3 pos = rayOrigin + rayDir * t;
        float d = map(pos).sdf;
        if (d < u_hitThresh || t > u_maxDist) break;
        t += d;
    }
    return t;
}

// === Pbr Lighting ======================================================== ✣ =

float shadowMarch(vec3 hitPos, vec3 lightDir) {
    float t = 0.001;
    for (int i = 0; i < 256; ++i) {
        
        vec3 pos = hitPos + lightDir * t;
        
        float dist = map(pos).sdf;
       
        if (dist < 0.0001) return 0.0;
        if (t > 20.0) break;
        t += dist;
    }
    return 1.0;
}

//normal calculations
vec3 calcNormal( vec3 pos ) {
    float e = 0.0001;
    return normalize(vec3(
        map(pos + vec3(e, 0, 0)).sdf - map(pos - vec3(e, 0, 0)).sdf,
        map(pos + vec3(0, e, 0)).sdf - map(pos - vec3(0, e, 0)).sdf,
        map(pos + vec3(0, 0, e)).sdf - map(pos - vec3(0, 0, e)).sdf
    ));
}

//Normal Distribution Function 
float ggxDistribution(float nDotH, surface surf){
    float alpha2 = surf.roughness * surf.roughness * surf.roughness * surf.roughness;
    float d = nDotH * nDotH * (alpha2 - 1.0) + 1.0;
    float ggxDistr = alpha2 / (PI * d * d);
    return ggxDistr; 
}

//Smith geometry 
float geomSmith(float nDotV, float nDotL, surface surf){

    float k = (surf.roughness + 1.0) * (surf.roughness + 1.0) / 8.0; 
    float gV = nDotV / ( nDotV * (1.0 - k) + k );
    float gL = nDotL / ( nDotL * (1.0 - k) + k );

    return gV * gL;
}

//schlick fresnel 
vec3 schlickFresnel(float vDotH, surface surf){
    vec3 F0 = mix(vec3(0.04), surf.color, surf.isMetal);
    vec3 fresnel = F0 + (1.0 - F0) * pow((1.0 - vDotH), 5.0);
    return fresnel;
}

//PBR Main Function
vec3 calcPBR(baseLight light, surface surf, vec3 rayOrigin, vec3 hitPos, vec3 posDir, bool isDirLight){
    
    vec3 lightIntensity = light.color * light.diffuseIntensity;
    vec3 l = vec3(0.0);

    if (isDirLight) {
        l = -posDir.xyz;
    } else {
        l = posDir - hitPos; 
        float lightToHit = length(l);
        l = normalize(l);
        lightIntensity /= (lightToHit * lightToHit); 
    }

    vec3 n = normalize(calcNormal(hitPos));
    vec3 lightDir = normalize(u_lightDir);
    vec3 viewDir = normalize(rayOrigin - hitPos);
    vec3 halfwayDir = normalize(lightDir + viewDir);

    float nDotH = max(dot(n, halfwayDir), 0.0);
    float vDotH = max(dot(viewDir, halfwayDir), 0.0);
    float nDotL = max(dot(n, lightDir), 0.0);
    float nDotV = max(dot(n, viewDir), 0.0);


    vec3 F = schlickFresnel(vDotH, surf);
    vec3 kS = F;
    vec3 kD = 1.0 - kS; 
    vec3 fLambert = surf.color;

    //kD + kS = 1.0; 
    vec3 diffuse = kD * fLambert / PI; 


    vec3 specularNominator = F * ggxDistribution(nDotH, surf) * geomSmith(nDotV, nDotL, surf);
    float specularDenominator = 4.0 * nDotL * nDotV + 0.0001;
    vec3 specular = specularNominator / specularDenominator;
    vec3 ambient = light.color * light.ambientIntensity * surf.color;

    float shadow = shadowMarch(hitPos, lightDir);

    vec3 finalColor = ambient + (diffuse + specular) * lightIntensity * nDotL * shadow;
    return finalColor;
}


void main() {

    vec2 uv = vUv.xy;
    vec3 rayOrigin = u_camPos;
    vec3 rayDir = (u_camInvProjMat * vec4(uv * 2.0 - 1.0, 0.0, 1.0)).xyz;
    rayDir = normalize((u_camToWorldMat * vec4(rayDir, 0.0)).xyz);
    baseLight light;
    light.color = u_lightColor;
    light.diffuseIntensity = u_diffIntensity;
    light.ambientIntensity = u_ambientIntensity;
    

    float hitDist = surfaceMarch(rayOrigin, rayDir);
    vec3 surfaceColor = vec3(0.0);
     
    if (hitDist >= u_maxDist) {
        surfaceColor = u_clearColor;
    } else {
        vec3 hitPos = rayOrigin + rayDir * hitDist;
        surfaceColor = calcPBR(light, map(hitPos), rayOrigin, hitPos, u_lightDir, true);
    }
    float volStart, volEnd;
    vec4 volume = volumeMarch(rayOrigin, rayDir, hitDist, volStart, volEnd);

    vec4 fogC = fogLayer( hitDist - volEnd);

    vec4 fogA = fogLayer(volStart);

    
    //layer on effects back to front
    vec3 final = surfaceColor;
    final = fogC.rgb +  fogC.a * final;
    final = volume.rgb + volume.a * final;
    final = fogA.rgb + fogA.a * final;

    fragColor = vec4(final, 1.0);

}
