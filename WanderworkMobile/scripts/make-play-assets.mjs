// Builds the Google Play store graphics from the App Store screenshots.
//   node scripts/make-play-assets.mjs
// Output (store-assets/play/):
//   phone-1..4.png     1242 x 2208 (9:16). Play rejects images longer than 2:1,
//                      and the iPhone shots are 2.17:1, so each is centred on its
//                      own teal background colour instead of being cropped.
//   feature-graphic.png 1024 x 500, required by Play.
//   icon-512.png       512 x 512 hi-res icon, required by Play.
import sharp from 'sharp'
import { mkdir, readdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const src = path.join(root, 'store-assets')
const out = path.join(src, 'play')
await mkdir(out, { recursive: true })

const shots = (await readdir(src)).filter((f) => /^iphone-\d.*\.png$/.test(f)).sort()

async function bgColour(file) {
  const { data } = await sharp(file).extract({ left: 8, top: 8, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true })
  return { r: data[0], g: data[1], b: data[2], alpha: 1 }
}

const W = 1242, H = 2208
for (const [i, f] of shots.entries()) {
  const file = path.join(src, f)
  const background = await bgColour(file)
  const inner = await sharp(file).resize({ height: H }).toBuffer()
  const { width } = await sharp(inner).metadata()
  await sharp({ create: { width: W, height: H, channels: 3, background } })
    .composite([{ input: inner, left: Math.round((W - width) / 2), top: 0 }])
    .removeAlpha().png().toFile(path.join(out, `phone-${i + 1}.png`))
  console.log('phone', i + 1, f)
}

// Feature graphic: headline on the left, the app's feed card on the right.
const first = path.join(src, shots[0])
const teal = await bgColour(first)
const hex = `#${[teal.r, teal.g, teal.b].map((v) => v.toString(16).padStart(2, '0')).join('')}`
// The app card in the first screenshot, from its top edge down to the first job.
const card = await sharp(first).extract({ left: 120, top: 460, width: 1080, height: 1900 }).resize({ height: 470 }).toBuffer()
const cardMeta = await sharp(card).metadata()
const mask = Buffer.from(`<svg width="${cardMeta.width}" height="${cardMeta.height}"><rect width="100%" height="100%" rx="18" ry="18"/></svg>`)
const roundedCard = await sharp(card).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer()
const text = Buffer.from(`<svg width="1024" height="500" xmlns="http://www.w3.org/2000/svg">
  <style>.t{font-family:'Segoe UI',Manrope,Arial,sans-serif;fill:#fff}</style>
  <text x="56" y="120" class="t" font-size="26" font-weight="700" letter-spacing="5" opacity="0.85">WANDER/WORK</text>
  <text x="56" y="205" class="t" font-size="50" font-weight="800">Remote jobs you</text>
  <text x="56" y="265" class="t" font-size="50" font-weight="800">can take from</text>
  <text x="56" y="325" class="t" font-size="50" font-weight="800">anywhere</text>
  <text x="56" y="395" class="t" font-size="22" opacity="0.85">Matched to you. Checked for where you can work.</text>
</svg>`)
await sharp({ create: { width: 1024, height: 500, channels: 3, background: hex } })
  .composite([{ input: text, left: 0, top: 0 }, { input: roundedCard, left: 1024 - cardMeta.width - 48, top: 30 }])
  .removeAlpha().png().toFile(path.join(out, 'feature-graphic.png'))
console.log('feature graphic')

// 512 x 512 icon from the largest launcher icon source.
const iconFiles = await readdir(path.join(root, 'resources')).catch(() => [])
const iconSrc = ['icon.png', 'icon-source.png'].find((f) => iconFiles.includes(f))
if (iconSrc) {
  await sharp(path.join(root, 'resources', iconSrc)).resize(512, 512).png().toFile(path.join(out, 'icon-512.png'))
  console.log('icon from resources/' + iconSrc)
} else {
  console.log('no resources/icon*.png found; export the 512 icon from Android Studio Image Asset')
}
