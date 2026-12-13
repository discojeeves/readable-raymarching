#version 300 es
precision highp float;

#define PI 3.14159265358979
// From vertex shader
in vec2 vUv;
out vec4 fragColor;

// Uniforms
uniform vec3 u_matColors[8];
uniform float u_matRoughness[8];
uniform vec3 u_clearColor;

uniform float u_hitThresh;
uniform float u_maxDist;
uniform int u_maxSteps;

uniform vec3 u_camPos;
uniform mat4 u_camToWorldMat;
uniform mat4 u_camInvProjMat;

uniform vec3 u_lightDir;
uniform vec3 u_lightColor;

uniform float u_diffIntensity;
uniform float u_ambientIntensity;

uniform float u_time;

//
// ─── Structs ───────────────────────────────────────────────────────────── ✣ ─
//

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


//
// ─── Combining Shapes ──────────────────────────────────────────────────── ✣ ─
//
// `union` is a reserved word in GLSL, hence the `op` prefix.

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


//
// ─── Combining Shapes (with materials) ─────────────────────────────────── ✣ ─
//
// Same operators, but the material comes along. Smooth joins blend materials too.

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


//
// ─── Rotation Helpers ──────────────────────────────────────────────────── ✣ ─
//
// pos.xz *= rotate2D(angle) spins a shape around the y-axis (pos.xy: z-axis, etc).

mat2 rotate2D( float angleRadians ) {
    float sinAngle = sin(angleRadians);
    float cosAngle = cos(angleRadians);
    return mat2(cosAngle, -sinAngle, sinAngle, cosAngle);
}

mat2 rotate2DDegrees( float angleDegrees ) {
    return rotate2D(radians(angleDegrees));
}


//--- Scene Modules -------------------------------------------
surface balls(vec3 pos,  vec3 masterPos ) {
    surface sphere1;
    sphere1.color = u_matColors[0];
    sphere1.roughness = u_matRoughness[0];
    sphere1.isMetal = 0.0;

    surface sphere2;
    sphere2.color = u_matColors[1];
    sphere2.roughness = u_matRoughness[1];
    sphere2.isMetal = 0.0;

    surface sphere3;
    sphere3.color = u_matColors[2];
    sphere3.roughness = u_matRoughness[2];
    sphere3.isMetal = 0.0;

    
    vec3 sphere1Pos = vec3(
        masterPos.x -cos(u_time *0.7) - 0.3 * cos(u_time * 2.3),
        masterPos.y -sin(u_time * 1.1) - 0.2 * sin(u_time * 3.1),
        masterPos.z
    );

    vec3 sphere2Pos = vec3(
        masterPos.x +cos(u_time * 1.1) + 0.3 * cos(u_time * 2.7),
        masterPos.y +sin(u_time * 1.0) + 0.2 * sin(u_time * 0.8),
        masterPos.z
    );

    vec3 sphere3Pos = vec3(
        masterPos.x,
        masterPos.y,
        masterPos.z
    );
    
    sphere1.sdf = sdSphere(pos - sphere1Pos, 0.5);

    sphere2.sdf = sdSphere(pos - sphere2Pos, 0.4);

    sphere3.sdf = sdSphere(pos - sphere3Pos, 0.3);

    surface balls1 = opSmoothUnion(sphere1, sphere2, 0.5);
    surface ballsFinal = opSmoothUnion(balls1, sphere3, 0.5);

    return ballsFinal;

}

float arrow( vec3 pos, vec3 startPos, vec3 endPos, float headLength, float headAngle, float radius) {
    float body = sdCapsule(pos, startPos, endPos, radius);
    vec3 g = pos;
    g.y = abs(pos.y);

   
    float x2 = endPos.x - headLength * cos(radians(headAngle));
    float y2 = endPos.y + headLength * sin(radians(headAngle));

    vec3 headStartPos = vec3(x2, y2, endPos.z);

    float head = sdCapsule(g, headStartPos, endPos, radius);

    float arrow = opUnion(body, head);
    
    return arrow;

}

surface origin( vec3 pos, float scale  ) { 
    surface x;
    surface y;
    surface z;

    vec3 a = vec3(-1.0, 0.0, 0.0);
    vec3 b = vec3(1.0, 0.0, 0.0); 
    float headLen = 0.5;
    float headAngle = 35.0;
    float radius = 0.04;
    x.sdf = arrow(pos / scale, a, b, headLen, headAngle, radius) * scale;

    vec3 g = pos;

    g.xy *= rotate2DDegrees(-90.0);

    y.sdf = arrow(g / scale, a, b, headLen, headAngle, radius) * scale;

    vec3 h = pos;

    h.xz *= rotate2DDegrees(-90.0);
    z.sdf = arrow(h / scale, a, b, headLen, headAngle, radius) * scale;


    x.color = vec3(1.0, 0.0, 0.0);
    x.roughness = 0.5;
    x.isMetal = 0.0;

    y.color = vec3(0.0, 1.0, 0.0);
    y.roughness = 0.5;
    y.isMetal = 0.0;

    z.color = vec3(0.0, 0.0, 1.0);
    z.roughness = 0.5;
    z.isMetal = 0.0;

    surface xy = opUnion(x, y);
    surface result = opUnion(xy, z);
    return result;


}

surface ground( vec3 pos ) {
    surface ground;

    ground.color = u_matColors[3];
    ground.roughness = u_matRoughness[3];
    ground.isMetal = 0.0;
    ground.sdf = sdPlane(pos, vec3(0.0, 1.0, 0.0), 1.5);

    return ground;
}





// ***** ***** ***** Scene ***** ***** *****

surface map(vec3 pos) {

    surface ground = ground(pos);

    surface origin = origin(pos, 1.0);

    surface defaultScene = opUnion(ground, origin);

    surface box; 
    box.sdf = sdBox(pos + 0.5, vec3(0.5));
    box.color = vec3(1.0);
    box.roughness = 0.5;
    box.isMetal = 0.0;

    surface result = opUnion(defaultScene, box);

    surface balls = balls(pos, vec3(3.0, 0.0, 0.0));

    result = opUnion(result, balls);
    return result;


}



// ***** Ray stuff *****

float rayMarch( vec3 rayOrigin, vec3 rayDir ) {
    float t = 0.0;
    for (int i = 0; i < u_maxSteps; ++i) {
        vec3 pos = rayOrigin + rayDir * t;
        float d = map(pos).sdf;
        if (d < u_hitThresh || t > u_maxDist) break;
        t += d;
    }
    return t;
}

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



// ***** ***** ***** PBR Shading ***** ***** *****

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

    float t = rayMarch(rayOrigin, rayDir);

    baseLight light;
    light.color = u_lightColor;
    light.diffuseIntensity = u_diffIntensity;
    light.ambientIntensity = u_ambientIntensity;


    if (t >= u_maxDist) {
        fragColor = vec4(u_clearColor, 1.0);
    } else {
        vec3 hitPos = rayOrigin + rayDir * t;
        surface hit = map(hitPos);
        vec3 color = calcPBR(light , hit, rayOrigin, hitPos, u_lightDir, true);
        fragColor = vec4(color, 1.0);
       
    }
}
