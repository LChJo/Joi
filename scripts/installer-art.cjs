const { Buffer } = require("node:buffer");

// The welcome panel and Finder backdrop are rendered from the same paths as the desktop icon.
const mark = `<g transform="translate(0 0)" fill="none" stroke="#103c34" stroke-width="4.4" stroke-linecap="round" stroke-linejoin="round">
 <path d="M25 17c-1 6-2 13-4 19-2 6-5 8-9 7-3-1-5-3-5-5M45 17c-6-2-12 3-13 10-1 7 2 11 7 10 6-1 11-7 11-13 0-4-2-7-5-7Zm19 1-3 13c-1 5 1 7 5 4"/>
 <circle cx="27" cy="6" r="2.8" fill="#103c34" stroke="none"/><circle cx="67" cy="6" r="2.8" fill="#103c34" stroke="none"/>
</g>`;
function panels(source) {
  const art = source.split('viewBox="0 0 120 110">')[1]?.split("</svg>")[0];
  if (!art) throw new Error("Missing Joi vector");
  return [
    {
      width: 164,
      height: 314,
      filename: "installer-sidebar.bmp",
      svg: `
      <rect width="164" height="314" fill="#edf4ef"/>
      <g transform="translate(17 19) scale(.59)">${mark}</g>
      <circle cx="82" cy="158" r="78" fill="none" stroke="#bed7c8" stroke-dasharray="1 3"/>
      <circle cx="82" cy="158" r="64" fill="#f7faf8"/>
      <g transform="translate(36 116) scale(.77)">${art}</g>
    `,
    },
    {
      width: 660,
      height: 410,
      filename: "dmg.png",
      svg: `
      <rect width="660" height="410" fill="#edf4ef"/>
      <g transform="translate(292 43)">${mark}</g>
      <g fill="#f7faf8" stroke="#ccdfd5" stroke-dasharray="2 4">
        <circle cx="168" cy="204" r="82"/><circle cx="492" cy="204" r="82"/>
      </g>
      <path d="M301 206h58m-16-16 16 16-16 16" fill="none" stroke="#1d624a" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
    `,
    },
  ];
}

function bitmap24(image, width, height) {
  const src = image.toBitmap({ scaleFactor: 1 });
  const stride = Math.ceil((width * 3) / 4) * 4;
  const out = Buffer.alloc(54 + stride * height);
  out.write("BM");
  out.writeUInt32LE(out.length, 2);
  out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14);
  out.writeUInt32LE(width, 18);
  out.writeUInt32LE(height, 22);
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(24, 28);
  out.writeUInt32LE(stride * height, 34);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const offset = 4 * (y * width + x);
      src.copy(out, 54 + stride * (height - y - 1) + 3 * x, offset, offset + 3);
    }
  return out;
}
module.exports = { panels, bitmap24 };
