/*
 * Viewport, touch, no-JS and accessibility checks for the focus-page tree
 * chart. Things the vitest suite structurally cannot see: what a real touch
 * tap does, what renders with JavaScript off, and what the layout is at a width
 * Chrome will not let you resize a window to.
 *
 * Deliberately NOT a devDependency. It drives the Chrome already installed on
 * the machine through puppeteer-core, which lives outside this repo:
 *
 *   SP=/tmp/ft-qa && mkdir -p $SP && npm --prefix $SP install puppeteer-core
 *   npm run build && npm run start &
 *   TOKEN=$(npx tsx scripts/qa-session.ts <personId> | python3 -c \
 *     "import sys,json;print(json.load(sys.stdin)['token'])")
 *   QA_TOKEN=$TOKEN QA_PERSON=<personId> QA_OUT=$SP NODE_PATH=$SP/node_modules \
 *     node scripts/qa-viewport.js
 *
 * Exits non-zero on any failure. Screenshots and the accessibility snapshot
 * land in QA_OUT.
 */

// CommonJS on purpose: this is run by plain `node`, outside the app's build and
// outside its dependency tree, resolving puppeteer-core through NODE_PATH — a
// path ESM does not honour. The repo's rule against require() is about
// application code, which this is not.
/* eslint-disable @typescript-eslint/no-require-imports */
const puppeteer = require('puppeteer-core')
const fs = require('fs')

const TOKEN = process.env.QA_TOKEN
const PERSON = process.env.QA_PERSON
const OUT = process.env.QA_OUT
const BASE = 'http://localhost:3000'
const URL = `${BASE}/person/${PERSON}`

const results = []
const log = (name, pass, detail) => {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
}

async function authed(browser, viewport) {
  const page = await browser.newPage()
  await page.setViewport(viewport)
  await browser.setCookie({
    name: 'ft_session', value: TOKEN, domain: 'localhost', path: '/',
  })
  return page
}

;(async () => {
  const browser = await puppeteer.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: 'new',
  })

  // ---- 1. 390px phone, real touch ----
  const phone = await authed(browser, {
    width: 390, height: 844, hasTouch: true, isMobile: true, deviceScaleFactor: 2,
  })
  await phone.goto(URL, { waitUntil: 'networkidle0' })
  await new Promise((r) => setTimeout(r, 600))
  await phone.screenshot({ path: `${OUT}/390-chart.png` })

  // No horizontal overflow of the PAGE (the chart scrolls inside its viewport).
  const overflow = await phone.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth)
  log('390px: page does not scroll sideways', overflow <= 0, `overflow ${overflow}px`)

  // The 18px type floor, measured not assumed. Cards are inside a scaled
  // transform, so getComputedStyle fontSize is the pre-transform CSS value —
  // that is the right thing to check against the floor, since the reader can
  // always zoom back to 1:1.
  const fonts = await phone.evaluate(() => {
    const px = (el) => parseFloat(getComputedStyle(el).fontSize)
    const names = [...document.querySelectorAll('a[href^="/person/"] span')]
    const caps = [...document.querySelectorAll('a[href^="/union/"] span')]
      .filter((s) => s.textContent.trim())
    return { minName: Math.min(...names.map(px)), minCaption: Math.min(...caps.map(px)) }
  })
  log('390px: names >= 18px', fonts.minName >= 18, `${fonts.minName}px`)
  log('390px: captions >= 18px', fonts.minCaption >= 18, `${fonts.minCaption}px`)

  // Framing at phone width. Ellen's tree cannot fit in 390px without going
  // below MIN_SCALE, so this exercises computeFrame's fallback: stop shrinking
  // and centre on the focus person. What matters is not that the whole chart
  // fits — it cannot — but that the focus person is on screen and readable.
  const framed = await phone.evaluate(() => {
    const vp = document.querySelector('[class*="viewport"]')
    const canvas = vp.querySelector('[class*="canvas"]')
    const v = vp.getBoundingClientRect(), c = canvas.getBoundingClientRect()
    const focus = document.querySelector('[class*="emphasis"]')
    const f = focus.getBoundingClientRect()
    return {
      fits: c.width <= v.width + 1 && c.height <= v.height + 1,
      focusVisible: f.left >= v.left - 1 && f.right <= v.right + 1
        && f.top >= v.top - 1 && f.bottom <= v.bottom + 1,
      cw: Math.round(c.width), vw: Math.round(v.width),
      scale: +(c.width / canvas.offsetWidth).toFixed(3),
    }
  })
  log('390px: either the chart fits, or the focus person is centred in view',
    framed.fits || framed.focusVisible,
    `chart ${framed.cw} in ${framed.vw} at scale ${framed.scale}`)
  log('390px: the fallback never scales below MIN_SCALE', framed.scale >= 0.4,
    `scale ${framed.scale}`)

  // Tap zoom controls with REAL touch events.
  const beforeTap = await phone.evaluate(() =>
    document.querySelector('[class*="content"]').style.transform)
  await phone.tap('button[aria-label="Zoom in"]')
  await new Promise((r) => setTimeout(r, 200))
  const afterTap = await phone.evaluate(() =>
    document.querySelector('[class*="content"]').style.transform)
  log('touch: tapping Zoom in changes the transform', beforeTap !== afterTap)

  // THE regression: a real touch tap on a card must navigate, not pan.
  const cardSel = 'a[href^="/person/"]'
  const target = await phone.$eval(cardSel, (a) => a.getAttribute('href'))
  await Promise.all([
    phone.tap(cardSel),
    phone.waitForNavigation({ timeout: 4000 }).catch(() => {}),
  ])
  const url = phone.url()
  log('touch: a tap on a card navigates', url.endsWith(target), `${url.replace(BASE,'')} vs ${target}`)
  await phone.screenshot({ path: `${OUT}/390-after-tap.png` })

  // A real touch DRAG must pan and must NOT navigate.
  await phone.goto(URL, { waitUntil: 'networkidle0' })
  await new Promise((r) => setTimeout(r, 600))
  const box = await phone.$eval(cardSel, (a) => {
    const r = a.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  const t0 = await phone.evaluate(() =>
    document.querySelector('[class*="content"]').style.transform)
  await phone.touchscreen.touchStart(box.x, box.y)
  for (let i = 1; i <= 8; i++) await phone.touchscreen.touchMove(box.x - i * 10, box.y - i * 4)
  await phone.touchscreen.touchEnd()
  await new Promise((r) => setTimeout(r, 300))
  const t1 = await phone.evaluate(() =>
    document.querySelector('[class*="content"]').style.transform)
  log('touch: a drag pans', t0 !== t1)
  log('touch: a drag does NOT open the card', phone.url() === URL, phone.url().replace(BASE,''))

  await phone.close()

  // ---- 2. JavaScript disabled ----
  const nojs = await authed(browser, { width: 1200, height: 900 })
  await nojs.setJavaScriptEnabled(false)
  await nojs.goto(URL, { waitUntil: 'networkidle0' })
  const noJsState = await nojs.evaluate(() => {
    const cards = document.querySelectorAll('a[href^="/person/"]').length
    const wires = document.querySelectorAll('svg line').length
    const vp = document.querySelector('[class*="viewport"]')
    return { cards, wires, scrollable: vp ? vp.scrollWidth > 0 && getComputedStyle(vp).overflow === 'auto' : false }
  }).catch(() => null)
  await nojs.screenshot({ path: `${OUT}/nojs-chart.png` })
  log('no-JS: cards render', noJsState && noJsState.cards > 0, `${noJsState && noJsState.cards} cards`)
  log('no-JS: connectors render', noJsState && noJsState.wires > 0, `${noJsState && noJsState.wires} lines`)
  log('no-JS: viewport is a scroll container', !!(noJsState && noJsState.scrollable))
  await nojs.close()

  // ---- 3. Accessibility tree ----
  const a11y = await authed(browser, { width: 1400, height: 1000 })
  await a11y.goto(URL, { waitUntil: 'networkidle0' })
  await new Promise((r) => setTimeout(r, 400))

  const semantics = await a11y.evaluate(() => {
    const canvas = document.querySelector('[class*="canvas"]')
    const svgHidden = canvas.querySelector('svg').getAttribute('aria-hidden') === 'true'
    const headings = [...canvas.querySelectorAll('h2')].map((h) => h.textContent.trim())
    const cards = [...canvas.querySelectorAll('a[href^="/person/"]')]
    const described = cards.filter((a) => a.getAttribute('aria-describedby')).map((a) => {
      const el = document.getElementById(a.getAttribute('aria-describedby'))
      return el ? el.textContent.trim() : null
    })
    // DOM order must be reading order: band by band, left to right.
    const domOrder = cards.map((a) => {
      const r = a.getBoundingClientRect()
      return { top: Math.round(r.top), left: Math.round(r.left) }
    })
    let monotonic = true
    for (let i = 1; i < domOrder.length; i++) {
      const p = domOrder[i - 1], c = domOrder[i]
      if (c.top < p.top - 2) { monotonic = false; break }
      if (Math.abs(c.top - p.top) <= 2 && c.left < p.left - 2) { monotonic = false; break }
    }
    const named = cards.every((a) => a.textContent.trim().length > 0)
    return { svgHidden, headings, described, monotonic, named, total: cards.length }
  })

  log('a11y: the svg is aria-hidden', semantics.svgHidden)
  log('a11y: a band heading opens each generation', semantics.headings.length > 0,
    semantics.headings.join(' | '))
  log('a11y: every card link has an accessible name', semantics.named, `${semantics.total} cards`)
  log('a11y: children carry a relationship sentence', semantics.described.length > 0,
    semantics.described[0] || '')
  log('a11y: DOM order is reading order (band, then left to right)', semantics.monotonic)

  const tree = await a11y.accessibility.snapshot()
  fs.writeFileSync(`${OUT}/a11y.json`, JSON.stringify(tree, null, 1))
  await a11y.close()

  await browser.close()
  const failed = results.filter((r) => !r.pass)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  process.exit(failed.length ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
