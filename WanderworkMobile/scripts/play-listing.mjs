// Sets WanderWork's en-US store listing, contact details and graphics in one edit.
import fs from 'node:fs'
import path from 'node:path'
import { playClient } from './play-api.mjs'

const [saPath, assetsDir] = process.argv.slice(2)
const { call, upBase } = await playClient(saPath, 'io.wanderwork.app')

const fullDescription = `WanderWork finds remote jobs you can do from anywhere, and helps you land them.

Every listing is checked for the details job boards bury: where you're allowed to work from, time zones, who can apply, and pay when it's shared. No more getting halfway through an application to find out it's US only.

Tell WanderWork what you do and where you want to be, and it matches you with roles that fit. Open any job to see a clear summary, then apply on the company's own site.

Stand out with tailored cover letters and recruiter outreach written from your profile, using tokens included with your account.

WanderWork is free to start. Pro and Premium are monthly subscriptions that renew automatically until cancelled in Google Play.`

const edit = await call('POST', '/edits')
const e = `/edits/${edit.id}`
console.log('edit', edit.id)

await call('PUT', `${e}/details`, { defaultLanguage: 'en-US', contactEmail: 'support@wanderwork.io', contactWebsite: 'https://www.wanderwork.io' })
console.log('details set')

await call('PUT', `${e}/listings/en-US`, {
  language: 'en-US',
  title: 'WanderWork',
  shortDescription: 'Remote jobs matched to you, checked for where you can actually work from.',
  fullDescription,
})
console.log('listing text set')

async function image(type, file) {
  await call('POST', `${upBase}${e}/listings/en-US/${type}?uploadType=media`, fs.readFileSync(path.join(assetsDir, file)), 'image/png')
  console.log('uploaded', type, file)
}
for (const type of ['icon', 'featureGraphic', 'phoneScreenshots']) {
  await call('DELETE', `${e}/listings/en-US/${type}`).catch(() => {})
}
await image('icon', 'icon-512.png')
await image('featureGraphic', 'feature-graphic.png')
for (const n of [1, 2, 3, 4]) await image('phoneScreenshots', `phone-${n}.png`)

const done = await call('POST', `${e}:commit`)
console.log('committed', done.id)
