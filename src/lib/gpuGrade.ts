import { defaultSettings, gradeUniforms, type GradeOptions, type Settings } from "@/lib/codm";
import { FRAG, VERT } from "@/lib/gpuShader";

/*
 * applyGrade from codm.ts, run as a WebGL fragment shader. Same maths per
 * pixel, so the preview updates every frame while a slider moves instead of
 * redoing ~half a million pixels on the main thread. The CPU version stays
 * as the fallback.
 */

export type GradeGpu = {
  setSource: (src: HTMLCanvasElement) => void;
  /**
   * Grades with `s`; left of `split` shows the original, or the `pin` grade when given.
   * `opts.exposure` is the scene exposure for both sides. `opts.precision` is CPU-only and ignored here.
   */
  render: (s: Settings, split: number, pin?: Settings | null, opts?: GradeOptions) => void;
  dispose: () => void;
};

function init(canvas: HTMLCanvasElement): GradeGpu | null {
  const gl = canvas.getContext("webgl", {
    antialias: false,
    premultipliedAlpha: false,
    preserveDrawingBuffer: true,
  });
  if (!gl) return null;
  const sh = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
  };
  const vs = sh(gl.VERTEX_SHADER, VERT),
    fs = sh(gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return null;
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "aPos");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

  const u = (n: string) => gl.getUniformLocation(prog, n);
  const uBands = u("uBands"),
    uTint = u("uTint"),
    uP = u("uP"),
    uSize = u("uSize"),
    uSplitX = u("uSplitX"),
    uPin = u("uPin"),
    uBandsB = u("uBandsB"),
    uTintB = u("uTintB"),
    uPB = u("uPB"),
    uLuma = u("uLuma"),
    uSmooth = u("uSmooth"),
    uGamma = u("uGamma"),
    uInvGamma = u("uInvGamma"),
    uWhite = u("uWhite"),
    uGame = u("uGame"),
    uKey0 = u("uKey0"),
    uKey1Delta = u("uKey1Delta"),
    uKey2Delta = u("uKey2Delta"),
    uRamp = u("uRamp"),
    uKey0B = u("uKey0B"),
    uKey1DeltaB = u("uKey1DeltaB"),
    uKey2DeltaB = u("uKey2DeltaB"),
    uRampB = u("uRampB"),
    uLuma709 = u("uLuma709"),
    uExposure = u("uExposure"),
    uTransfer = u("uTransfer"),
    uAces = u("uAces"),
    uAcesE = u("uAcesE"),
    uAcesFloor = u("uAcesFloor"),
    uAcesWhite = u("uAcesWhite"),
    uNeutral = u("uNeutral"),
    uNeutralB = u("uNeutralB");
  let w = 1,
    h = 1;

  return {
    setSource(src) {
      w = canvas.width = src.width;
      h = canvas.height = src.height;
      gl.viewport(0, 0, w, h);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    },
    render(s, split, pin, opts) {
      const g = gradeUniforms(s, opts);
      gl.uniform4fv(uBands, g.bands);
      gl.uniform3fv(uTint, g.tint);
      gl.uniform4fv(uP, g.params);
      gl.uniform3fv(uLuma, g.luma);
      gl.uniform1f(uSmooth, g.smooth);
      gl.uniform1f(uGamma, g.displayGamma);
      gl.uniform1f(uInvGamma, g.invDisplayGamma);
      gl.uniform1f(uWhite, g.reinhardWhite);
      gl.uniform1f(uGame, g.useGameModel);
      gl.uniform4fv(uKey0, g.key0);
      gl.uniform4fv(uKey1Delta, g.key1Delta);
      gl.uniform4fv(uKey2Delta, g.key2Delta);
      gl.uniform4fv(uRamp, g.ramp);
      gl.uniform3fv(uLuma709, g.luma709);
      gl.uniform1f(uExposure, g.exposure);
      gl.uniform1f(uTransfer, g.pixelTransfer);
      gl.uniform4fv(uAces, g.aces);
      gl.uniform1f(uAcesE, g.acesE);
      gl.uniform1f(uAcesFloor, g.acesFloor);
      gl.uniform1f(uAcesWhite, g.acesWhite);
      gl.uniform1f(uNeutral, g.neutral);
      gl.uniform1f(uPin, pin ? 1 : 0);
      if (pin) {
        const b = gradeUniforms(pin, opts);
        gl.uniform4fv(uBandsB, b.bands);
        gl.uniform3fv(uTintB, b.tint);
        gl.uniform4fv(uPB, b.params);
        gl.uniform4fv(uKey0B, b.key0);
        gl.uniform4fv(uKey1DeltaB, b.key1Delta);
        gl.uniform4fv(uKey2DeltaB, b.key2Delta);
        gl.uniform4fv(uRampB, b.ramp);
        gl.uniform1f(uNeutralB, b.neutral);
      }
      gl.uniform2f(uSize, w, h);
      // same rounding as the CPU compositor: original left of round(w * split)
      gl.uniform1f(uSplitX, Math.min(w, Math.round(w * split)));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    dispose() {
      gl.deleteTexture(tex);
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
    },
  };
}

let supported: boolean | null = null;

// Some drivers link the program and then draw nothing; grade a grey pixel red and read it back.
function drawsGrade(g: GradeGpu, probe: HTMLCanvasElement): boolean {
  const src = document.createElement("canvas");
  src.width = src.height = 2;
  const ctx = src.getContext("2d");
  if (!ctx) return false;
  ctx.fillStyle = "#808080";
  ctx.fillRect(0, 0, 2, 2);
  g.setSource(src);
  const s = defaultSettings();
  s.zones.global = { hue: 0, tint: 100, sat: 50, bri: 50 };
  g.render(s, 0);
  const gl = probe.getContext("webgl");
  if (!gl) return false;
  const px = new Uint8Array(4);
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  return px[0] > px[2] + 40;
}

/** Builds the GPU grader on `canvas`, or returns null (canvas untouched) if WebGL can't run it. */
export function createGradeGpu(canvas: HTMLCanvasElement): GradeGpu | null {
  if (supported === null) {
    // probe on a throwaway canvas: once a canvas has a WebGL context it can't fall back to 2D
    const probe = document.createElement("canvas");
    const g = init(probe);
    supported = !!g && drawsGrade(g, probe);
    g?.dispose();
    (probe.getContext("webgl") as WebGLRenderingContext | null)?.getExtension("WEBGL_lose_context")?.loseContext();
  }
  return supported ? init(canvas) : null;
}
