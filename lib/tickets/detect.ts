import sharp from "sharp";

/**
 * Finds the plain white square in an uploaded ticket design — whatever angle the
 * designer tilted it to.
 *
 * The admin drops a white square into their artwork; no pixel coordinates, no
 * guessing in a form. The rule that matters is the shape, not the grid: a good
 * ticket design often puts the code block on a slant, and pasting an upright QR
 * into a tilted square looks like a mistake and leaves white wedges at the
 * corners. So the square is found as a quadrilateral:
 *
 *   1. threshold the image to "white / not white" at a working resolution
 *   2. flood-fill the white regions and keep them apart — the square is one
 *      region, and a white letterhead or a white margin is another
 *   3. for each candidate, take the convex hull of its outline and its
 *      minimum-area enclosing rectangle (rotating calipers)
 *   4. keep the largest region whose rectangle is square (sides within 15% of
 *      each other) and whose body actually fills that rectangle — which is what
 *      separates a square from a circle, a letter or a border
 *
 * What comes back is the square's side, its centre (as a bounding box, so old
 * callers keep working) and the angle it sits at. The QR is then rotated by the
 * same angle before it is pasted in, so the code is square to the *design*, not
 * to the page.
 *
 * Returns null when there is no square, and the caller tells the admin to add
 * one — much better than silently pasting a QR somewhere arbitrary.
 */

export type DetectedSquare = {
  /** Top-left of the axis-aligned bounding box, in design pixels. */
  x: number;
  y: number;
  /** The square's own side — not the bounding box's, which is longer when tilted. */
  size: number;
  /** Degrees clockwise from horizontal. 0 for an upright square. */
  angle: number;
  /** How "square" and how large the accepted candidate was, for diagnostics. */
  confidence: number;
};

export type DetectOptions = {
  /** 0–255. A pixel counts as white when all channels are at least this. */
  threshold?: number;
  /** Ignore candidates smaller than this fraction of the image's short side. */
  minFraction?: number;
};

const CHANNELS = 3;

/**
 * The white border a QR needs around it, in modules.
 *
 * Four is the number in the standard, and it is not decoration: a scanner finds
 * the symbol's edge by the contrast between the code and the *white* around it.
 * With no quiet zone the code ends against the artwork and many phones just do
 * not lock on.
 */
export const QUIET_MODULES = 4;

/** Detection runs on a smaller copy: a 4K design is the same square at 1200 px. */
const WORKING_SIDE = 1100;

type Point = { x: number; y: number };

type Component = {
  id: number;
  area: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
};

/** Flood-fill the white mask into separate regions, four-connected. */
function labelRegions(mask: Uint8Array, width: number, height: number) {
  const labels = new Int32Array(width * height);
  const stack = new Int32Array(width * height);
  const components: Component[] = [];
  let next = 0;

  for (let seed = 0; seed < mask.length; seed++) {
    if (!mask[seed] || labels[seed]) continue;
    const id = ++next;
    let sp = 0;
    stack[sp++] = seed;
    labels[seed] = id;
    let area = 0;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;

    while (sp > 0) {
      const p = stack[--sp];
      const x = p % width;
      const y = (p - x) / width;
      area++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      if (x > 0 && mask[p - 1] && !labels[p - 1]) {
        labels[p - 1] = id;
        stack[sp++] = p - 1;
      }
      if (x + 1 < width && mask[p + 1] && !labels[p + 1]) {
        labels[p + 1] = id;
        stack[sp++] = p + 1;
      }
      if (y > 0 && mask[p - width] && !labels[p - width]) {
        labels[p - width] = id;
        stack[sp++] = p - width;
      }
      if (y + 1 < height && mask[p + width] && !labels[p + width]) {
        labels[p + width] = id;
        stack[sp++] = p + width;
      }
    }

    components.push({ id, area, minX, minY, maxX, maxY });
  }

  return { labels, components };
}

/** Pixels of one region that touch the outside — the outline, not the fill. */
function outlineOf(
  labels: Int32Array,
  width: number,
  height: number,
  c: Component
): Point[] {
  const points: Point[] = [];
  for (let y = c.minY; y <= c.maxY; y++) {
    for (let x = c.minX; x <= c.maxX; x++) {
      const p = y * width + x;
      if (labels[p] !== c.id) continue;
      const edge =
        x === 0 ||
        y === 0 ||
        x === width - 1 ||
        y === height - 1 ||
        labels[p - 1] !== c.id ||
        labels[p + 1] !== c.id ||
        labels[p - width] !== c.id ||
        labels[p + width] !== c.id;
      if (edge) points.push({ x, y });
    }
  }
  return points;
}

/** Andrew's monotone chain. */
function convexHull(points: Point[]): Point[] {
  if (points.length < 3) return points;
  const sorted = [...points].sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  const cross = (o: Point, a: Point, b: Point) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Point[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Point[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/** The smallest rectangle that holds the hull, and the angle it sits at. */
function minAreaRect(hull: Point[]): { width: number; height: number; angle: number } | null {
  if (hull.length < 4) return null;
  let best: { width: number; height: number; angle: number; area: number } | null = null;

  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    const ux = dx / len;
    const uy = dy / len;
    const vx = -uy;
    const vy = ux;

    let uMin = Infinity;
    let uMax = -Infinity;
    let vMin = Infinity;
    let vMax = -Infinity;
    for (const p of hull) {
      const u = p.x * ux + p.y * uy;
      const v = p.x * vx + p.y * vy;
      if (u < uMin) uMin = u;
      if (u > uMax) uMax = u;
      if (v < vMin) vMin = v;
      if (v > vMax) vMax = v;
    }
    const width = uMax - uMin;
    const height = vMax - vMin;
    const area = width * height;
    if (!best || area < best.area) {
      best = { width, height, angle: (Math.atan2(dy, dx) * 180) / Math.PI, area };
    }
  }
  if (!best) return null;
  return { width: best.width, height: best.height, angle: best.angle };
}

/** Fold an angle into (-45, 45]: a square has no front, so 87° is -3°. */
function tidyAngle(angle: number): number {
  let a = angle % 90;
  if (a > 45) a -= 90;
  if (a <= -45) a += 90;
  return Math.round(a * 100) / 100;
}

export async function detectWhiteSquare(
  input: Buffer | string,
  options: DetectOptions = {}
): Promise<DetectedSquare | null> {
  const threshold = options.threshold ?? 244;
  const minFraction = options.minFraction ?? 0.08;

  const meta = await sharp(input).metadata();
  const fullW = meta.width ?? 0;
  const fullH = meta.height ?? 0;
  if (!fullW || !fullH) return null;

  const scale = Math.min(1, WORKING_SIDE / Math.max(fullW, fullH));
  const workW = Math.max(1, Math.round(fullW * scale));
  const workH = Math.max(1, Math.round(fullH * scale));

  const { data, info } = await sharp(input)
    .flatten({ background: "#ffffff" }) // a transparent PNG has no "white"
    .removeAlpha()
    .resize({ width: workW, height: workH, fit: "fill", kernel: "nearest" })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = info.width;
  const height = info.height;
  const mask = new Uint8Array(width * height);
  for (let i = 0, p = 0; p < mask.length; p++, i += CHANNELS) {
    if (data[i] >= threshold && data[i + 1] >= threshold && data[i + 2] >= threshold) {
      mask[p] = 1;
    }
  }

  const { labels, components } = labelRegions(mask, width, height);
  const shortSide = Math.min(width, height);
  const minSize = Math.max(24, Math.floor(shortSide * minFraction));

  let best: (DetectedSquare & { side: number }) | null = null;

  for (const c of components) {
    const bw = c.maxX - c.minX + 1;
    const bh = c.maxY - c.minY + 1;
    if (bw < minSize || bh < minSize) continue;
    if (c.area < minSize * minSize * 0.5) continue;

    const hull = convexHull(outlineOf(labels, width, height, c));
    const rect = minAreaRect(hull);
    if (!rect) continue;

    const side = (rect.width + rect.height) / 2;
    if (side < minSize) continue;

    // A square's rectangle is a square, and the region fills it. A circle fills
    // 78% of its box, a letter far less, a border almost none — all refused.
    const aspect = Math.min(rect.width, rect.height) / Math.max(rect.width, rect.height);
    const fill = c.area / (rect.width * rect.height);
    if (aspect < 0.85 || fill < 0.86) continue;

    const angle = tidyAngle(rect.angle);
    const rad = (Math.abs(angle) * Math.PI) / 180;
    // The bounding box of a tilted square is longer than its side; the centre is
    // the same either way, which is what the QR is placed from.
    const boxSide = side * (Math.cos(rad) + Math.sin(rad));
    const centreX = (c.minX + c.maxX) / 2;
    const centreY = (c.minY + c.maxY) / 2;

    const confidence = Math.max(
      0,
      Math.min(1, (side / shortSide) * aspect * Math.min(1, (fill - 0.8) / 0.15))
    );

    if (!best || side > best.side) {
      best = {
        x: (centreX - boxSide / 2) / scale,
        y: (centreY - boxSide / 2) / scale,
        size: side / scale,
        angle,
        confidence,
        side,
      };
    }
  }

  if (!best) return null;
  const { side: _side, ...square } = best;
  return square;
}

/**
 * The QR payload for a booking, and how big its square has to be to be usable.
 *
 * Measured, not guessed. A phone camera needs roughly 5 pixels per module before
 * it can read a code off a screen or a printed ticket, and the QR is pasted at
 * 80% of the square:
 *
 *   86-char URL, 53×53 modules → needs a 330 px square
 *   69-char URL, 41×41 modules → needs a 255 px square
 *
 * A ticket is laid out at its natural size — a 1440 px design is shown around
 * 380 px wide in a mail client — so the square is also checked as a *fraction of
 * the design*, not just in pixels. A square that is 25% of a 1440 px design and
 * one that is 25% of an 800 px design are equally scannable on a phone, while an
 * absolute pixel count would pass the first and fail the second for no reason.
 */
export const MIN_MODULES_PER_SIDE = 5;

export type SquareVerdict =
  | { ok: true; qrPx: number; pxPerModule: number }
  | { ok: false; reason: string };

/**
 * @param square      the detected square, in design pixels
 * @param designSize  { width, height } of the whole design
 * @param modules     how many modules the QR for this payload has
 */
export function checkSquareForQr(
  square: DetectedSquare,
  designSize: { width: number; height: number },
  modules: number
): SquareVerdict {
  const needed = modules * MIN_MODULES_PER_SIDE;
  const qrPx = Math.round(square.size * 0.8);
  const pxPerModule = qrPx / modules;

  if (square.size >= needed) {
    return { ok: true, qrPx, pxPerModule };
  }

  // Too small in absolute pixels — is it still large *for this design*? A 1200 px
  // design printed at 100 mm gives the code 10 mm, which scans; the same 1200 px
  // design shown 380 px wide in a mail client does not. The practical floor is
  // the fraction, so accept a design where the square is at least the fraction
  // below, and tell the admin exactly what to fix when it is not.
  const fraction = square.size / Math.min(designSize.width, designSize.height);
  const MIN_FRACTION = 0.18;

  if (fraction >= MIN_FRACTION) {
    return { ok: true, qrPx, pxPerModule };
  }

  return {
    ok: false,
    reason:
      `The white square is ${square.size}px, which is ${Math.round(fraction * 100)}% of the ` +
      `design. The QR code needs about ${needed}px here to scan reliably. ` +
      `Make the square at least ${Math.ceil(needed / 10) * 10}px — or about ${Math.round(
        MIN_FRACTION * 100
      )}% of the design's shorter side — and upload again.`,
  };
}

/**
 * How many modules the QR for `payload` will have. Used before a design is
 * accepted, so the admin is told the truth rather than a guessed 160 px.
 */
export async function qrModuleCount(qrPayload: string): Promise<number> {
  const { default: QRCode } = await import("qrcode");
  // The quiet zone counts: the symbol the camera has to find is the data modules
  // *plus* the white border around them, and `composeTicket` draws both.
  const { modules } = await QRCode.create(qrPayload, { errorCorrectionLevel: "Q" });
  return modules.size + QUIET_MODULES * 2;
}

/**
 * Pastes a QR code into a detected square.
 *
 * `inset` is the fraction of the square left as padding on each side. It is
 * small on purpose: the code now carries its own quiet zone (four modules of
 * white, inside the image), so the white square is already the margin. Leaving
 * 10% of the square empty as padding *as well* just made the code smaller than
 * it needed to be — and a smaller code is the one that does not scan.
 *
 * The admin's rule is unchanged: draw a white square about a fifth of the
 * design, and the code fills it.
 */
export async function composeTicket({
  design,
  qrPayload,
  square,
  inset = 0.03,
  format = "png",
}: {
  design: Buffer | string;
  qrPayload: string;
  square: DetectedSquare;
  inset?: number;
  format?: "png" | "jpeg";
}): Promise<{ image: Buffer; width: number; height: number }> {
  const { default: QRCode } = await import("qrcode");

  /**
   * Why the code is built this way — it is the answer to "sometimes it does not
   * scan", and every line here is one of the reasons.
   *
   *   · **A quiet zone.** The code used to be drawn edge to edge (`margin: 0`).
   *     Screenshots of real tickets showed the symbol ending wherever the white
   *     square ended, so there was nothing for a scanner to find the edge
   *     against. Four modules of white now travel *inside* the image, which is
   *     free — the square is white anyway.
   *   · **Level Q, not H.** The heaviest error correction makes the symbol about
   *     a third denser: more, smaller modules for the same physical width. On a
   *     phone screen at arm's length that is a worse trade than the redundancy it
   *     buys. Q still recovers a quarter of the code — a crease, a thumbprint.
   *   · **Whole pixels per module.** Resizing 41 modules into an arbitrary width
   *     gives modules 7.3 px wide and, after rounding, some 7 and some 8. Scanners
   *     expect a grid. The code is sized to an exact multiple of its module count
   *     and centred in the square.
   *   · **Enough pixels.** If the design gives the square too few pixels, the
   *     artwork is scaled up rather than the code being drawn too fine to read.
   *
   * None of this changes the design: the QR still fills the white square the
   * admin drew, at about 80% of it.
   *
   *   · **The square's own angle.** A tilted white square gets a tilted code.
   *     The QR is rotated by the angle the square sits at, about its own centre,
   *     then pasted into the square's centre. An upright code in a slanted square
   *     leaves white wedges at two corners and ink at the other two, which is
   *     what the office noticed on their own artwork. Rotating with a transparent
   *     background means only the rotated white square of the QR is painted; the
   *     artwork between its corners is untouched.
   */
  const MIN_PX_PER_MODULE = 4;

  const qr = await QRCode.toBuffer(qrPayload, {
    type: "png",
    scale: 1,
    margin: QUIET_MODULES,
    errorCorrectionLevel: "Q",
    color: { dark: "#000000", light: "#ffffff" },
  });

  // `margin` is part of the buffer's width, so this is the whole symbol: data
  // modules plus the quiet zone on both sides.
  let qrModules = (await sharp(qr).metadata()).width ?? 29;
  if (!qrModules) qrModules = 29;

  let designBuffer = design;
  let squareOut = { ...square };
  const designMeta = await sharp(design).metadata();
  const designWidth = designMeta.width ?? 0;

  // Too few pixels under the code? Scale the artwork up — capped at 3×, because
  // a 300 px design blown up eight times is a different problem.
  if (square.size > 0 && square.size < qrModules * MIN_PX_PER_MODULE && designWidth) {
    const factor = Math.min(3, Math.ceil((qrModules * MIN_PX_PER_MODULE) / square.size));
    if (factor > 1) {
      designBuffer = await sharp(design)
        .resize({ width: Math.round(designWidth * factor), kernel: "lanczos3" })
        .png()
        .toBuffer();
      squareOut = {
        x: Math.round(square.x * factor),
        y: Math.round(square.y * factor),
        size: Math.round(square.size * factor),
        angle: square.angle ?? 0,
        confidence: square.confidence,
      };
    }
  }

  // The admin's inset is the breathing room around the symbol; the quiet zone is
  // already inside the image, so this only has to keep it off the artwork.
  const usable = Math.max(qrModules, Math.floor(squareOut.size * (1 - inset * 2)));
  const perModule = Math.max(1, Math.floor(usable / qrModules));
  const size = perModule * qrModules;

  const scaled = await sharp(qr)
    .resize(size, size, { kernel: "nearest" }) // never blur a QR's edges
    .png()
    .toBuffer();

  const meta = await sharp(designBuffer).metadata();
  const angle = squareOut.angle ?? 0;
  const rad = (Math.abs(angle) * Math.PI) / 180;

  // A rotated square is longer across than its side, so the centre — not the
  // bounding box — is what the code is placed from.
  const boxSide = squareOut.size * (Math.cos(rad) + Math.sin(rad));
  const centreX = squareOut.x + boxSide / 2;
  const centreY = squareOut.y + boxSide / 2;

  /**
   * Rotated at 3× and brought back down.
   *
   * sharp rotates with interpolation, so turning a 40-module code by 9° at its
   * final size sands the module edges; rotating big and resampling down keeps
   * them square while the corners get a clean anti-aliased edge. The background
   * is transparent, so only the rotated white square of the code is painted onto
   * the artwork — the four triangular gaps outside it keep the print underneath.
   */
  let stamp = scaled;
  if (Math.abs(angle) > 0.05) {
    const big = size * 3;
    stamp = await sharp(scaled)
      .resize(big, big, { kernel: "nearest" })
      .rotate(angle, { background: { r: 255, g: 255, b: 255, alpha: 0 } })
      .png()
      .toBuffer();
    stamp = await sharp(stamp)
      .resize(size, size, { fit: "inside", kernel: "lanczos3" })
      .png()
      .toBuffer();
  }

  const stampMeta = await sharp(stamp).metadata();
  const stampW = stampMeta.width ?? size;
  const stampH = stampMeta.height ?? size;

  // Clamped inside the artwork: a code that overhangs the white onto dark print
  // has a quiet zone on three sides only.
  const maxLeft = Math.max(0, (meta.width ?? stampW) - stampW);
  const maxTop = Math.max(0, (meta.height ?? stampH) - stampH);

  const image = await sharp(designBuffer)
    .composite([
      {
        input: stamp,
        left: Math.min(Math.max(0, Math.round(centreX - stampW / 2)), maxLeft),
        top: Math.min(Math.max(0, Math.round(centreY - stampH / 2)), maxTop),
      },
    ])
    .toFormat(format, format === "jpeg" ? { quality: 95 } : {})
    .toBuffer();

  return { image, width: meta.width ?? 0, height: meta.height ?? 0 };
}
