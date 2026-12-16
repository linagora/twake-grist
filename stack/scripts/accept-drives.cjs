// The members of the shared drives accept their invitations in Drive, as a person does: the stack takes the answer
// only from a session of the member on her own instance, so this goes through a browser.
//   node scripts/accept-drives.cjs alice erin
// Playwright comes from the Drive checkout next to this repository (../twake-drive).
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require(path.join(__dirname, '../../../twake-drive/node_modules/playwright'))

const dotenv = fs.readFileSync(path.join(__dirname, '../.env'), 'utf8')
const setting = (key) => dotenv.match(new RegExp(`^${key}=(.*)$`, 'm'))[1]
const password = setting('USER_PASSWORD')
const drive = (uid) => `http://drive.${uid}.${setting('STACK_DOMAIN')}:4680/`

;(async () => {
  const browser = await chromium.launch({ headless: true })
  for (const uid of process.argv.slice(2)) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'fr-FR' })
    const page = await context.newPage()
    await page.goto(drive(uid), { waitUntil: 'domcontentloaded' })
    await page.waitForURL(/auth\./, { timeout: 30000 }).catch(() => {})
    if (page.url().includes('://auth.')) {
      await page.fill('input[name="user"]', uid)
      await page.fill('input[name="password"]', password)
      await page.click('button[type="submit"], input[type="submit"]')
    }
    await page.waitForURL(/drive\./, { timeout: 60000 })
    let accepted = 0
    for (let i = 0; i < 5; i++) {
      await page.waitForTimeout(4000)
      const accept = page.getByRole('button', { name: /^accepter$|^accept$/i }).first()
      if (!(await accept.count())) break
      await accept.click()
      accepted++
    }
    console.log(`${uid}: ${accepted} accepted`)
    await context.close()
  }
  await browser.close()
})().catch((e) => {
  console.error(e)
  process.exit(2)
})
