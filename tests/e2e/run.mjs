// End-to-end tests: the real, built app is driven like a user would drive it.
// Run with `npm run test:e2e`. Screenshots of every step land in test-results/.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { PROJECT_ROOT, createFixture, launchApp, closeApp, makeTempDir, removeDir } from './harness.mjs'
import { startFakeOllama } from './fake-ollama.mjs'

const RESULTS = path.join(PROJECT_ROOT, 'test-results')
fs.rmSync(RESULTS, { recursive: true, force: true })
fs.mkdirSync(RESULTS, { recursive: true })

const failures = []
let passed = 0
let shotIndex = 0

// On GitHub Actions a failure is also reported as an annotation, so it shows on the run's summary page.
function annotate(title, error) {
    if (!process.env.GITHUB_ACTIONS) return
    const text = String(error?.stack || error).slice(0, 3000).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
    console.log(`::error title=${title.replace(/[,:]/g, ' ')}::${text}`)
}
for (const event of ['uncaughtException', 'unhandledRejection']) {
    process.on(event, error => {
        console.error(error)
        annotate('End-to-end run stopped', error)
        process.exit(1)
    })
}

async function step(name, fn) {
    try {
        await fn()
        passed++
        console.log(`  ok   ${name}`)
    } catch (error) {
        failures.push({ name, error })
        annotate(name, error)
        console.log(`  FAIL ${name}\n       ${String(error.message).split('\n').join('\n       ')}`)
    }
}

const shot = (page, name) => page.screenshot({ path: path.join(RESULTS, `${String(++shotIndex).padStart(2, '0')}-${name}.png`) })
const tid = (id) => `[data-testid="${id}"]`
const row = (page, name) => page.locator(tid('item-row')).filter({ hasText: name }).first()
const rowNames = (page) => page.locator(`${tid('item-row')} span.truncate`).allTextContents()
const lastToast = async (page) => (await page.locator(tid('toast')).last().textContent()) || ''
const crumbs = (page) => page.locator(`${tid('breadcrumbs')} button`).count()

/** Pick a model in one of the model menus ('' is "Automatic") */
async function chooseModel(page, picker, name) {
    await page.click(tid(picker))
    await page.click(`${tid('model-option')}[data-model="${name}"]`)
    await page.waitForSelector(tid('model-menu'), { state: 'detached' })
}

async function waitForExplore(page) {
    await page.waitForSelector(tid('explore'), { timeout: 30000 })
    await page.waitForSelector('.sunburst-arc, .sunburst-centre')
}

async function expectStats(page, text) {
    await page.waitForFunction(
        ([selector, expected]) => document.querySelector(selector)?.textContent?.includes(expected),
        [tid('scan-stats'), text], { timeout: 10000 }
    ).catch(async () => { throw new Error(`status bar should contain "${text}" but shows "${await page.textContent(tid('scan-stats'))}"`) })
}

const fixture = createFixture()
const userData = makeTempDir('data')
const trashDir = makeTempDir('trash')
const ollama = await startFakeOllama()
const env = { OLLAMA_HOST: ollama.url, SPACESCOPE_E2E_TRASH: trashDir }

// -------------------------------------------------------------------------------------------
console.log('\nFirst launch, scanning and browsing')
// -------------------------------------------------------------------------------------------
{
    const { app, page, problems } = await launchApp({ userData, pick: fixture, env })

    await step('starts on the welcome screen with a visible window', async () => {
        await page.waitForSelector(tid('welcome'))
        assert.equal(await page.evaluate(() => document.visibilityState), 'visible')
        assert.ok(await page.locator('.list-row').count() >= 1, 'quick-start places are listed')
        assert.match(await page.textContent(tid('welcome')), /Folders you open will appear here/)
        await shot(page, 'welcome')
    })

    await step('scans the chosen folder and shows totals, including hidden files', async () => {
        await page.click(tid('pick-folder'))
        await waitForExplore(page)
        await expectStats(page, '632 files')
        await expectStats(page, '13 folders')
        assert.match(await page.textContent(tid('details-size')), /^13\.\d MB$/)
        const names = await rowNames(page)
        for (const expected of ['.hidden', '報告 文件.txt', 'odd name #1 & (copy) 100%.txt', 'empty-folder', 'zero.txt']) {
            assert.ok(names.includes(expected), `list should contain ${expected}`)
        }
        assert.ok(await page.locator('.sunburst-arc').count() > 8, 'chart has arcs')
        await shot(page, 'explore')
    })

    await step('double-click looks inside a folder; text files are previewed, binary files are not', async () => {
        await row(page, 'documents').dblclick()
        await page.waitForFunction(sel => document.querySelectorAll(sel).length === 2, `${tid('breadcrumbs')} button`)
        assert.deepEqual((await rowNames(page)).sort(), ['archive.bin', 'notes.txt', 'report.md'])
        await row(page, 'report.md').click()
        assert.equal(await page.textContent(tid('details-name')), 'report.md')
        await page.waitForSelector(`${tid('details')} pre`)
        assert.match(await page.textContent(`${tid('details')} pre`), /Quarterly report/)
        await shot(page, 'text-preview')
        await row(page, 'archive.bin').click()
        await page.waitForFunction(sel => document.querySelector(sel)?.textContent?.includes('No preview available'), tid('details'))
    })

    await step('Backspace goes up and keeps the folder we came from selected', async () => {
        await page.keyboard.press('Escape')
        await page.keyboard.press('Backspace')
        await page.waitForFunction(sel => document.querySelectorAll(sel).length === 1, `${tid('breadcrumbs')} button`)
        assert.equal(await page.textContent(tid('details-name')), 'documents')
    })

    await step('images are previewed', async () => {
        await row(page, 'media').dblclick()
        await row(page, 'picture.png').click()
        await page.waitForFunction(sel => {
            const img = document.querySelector(sel)
            return img && img.complete && img.naturalWidth > 0
        }, `${tid('details')} img`)
        await shot(page, 'image-preview')
        await page.locator(`${tid('breadcrumbs')} button`).first().click()
        assert.equal(await crumbs(page), 1)
    })

    await step('a crowded folder is paged, and its smallest files are merged into one row', async () => {
        await row(page, 'cache').dblclick()
        await page.waitForFunction(sel => document.querySelector(sel)?.textContent?.includes('620 files'), tid('details'))
        // The first click of the double-click already shows the folder's details, so wait for the list itself.
        await page.waitForFunction(sel => document.querySelectorAll(sel).length === 200, tid('item-row'))
        await page.getByText(/Show \d+ more/).click()
        await page.getByText(/Show \d+ more/).click()
        assert.equal(await page.locator(tid('item-row')).count(), 501)
        assert.ok((await rowNames(page)).includes('120 smaller items'))
        await page.locator(`${tid('breadcrumbs')} button`).first().click()
    })

    await step('the largest files of the whole folder are one click away', async () => {
        await page.click(tid('tab-largest'))
        const names = await rowNames(page)
        assert.deepEqual(names.slice(0, 2), ['video.dat', 'archive.bin'])
        assert.ok(!names.some(n => n.includes('smaller items')), 'placeholders are not files')
        await shot(page, 'largest-files')
        await page.getByRole('button', { name: 'Contents' }).click()
    })

    await step('deleting a file asks first, then updates sizes without a rescan', async () => {
        await row(page, 'delete-me.bin').click()
        await page.click(tid('action-trash'))
        await page.waitForSelector(tid('confirm-trash'))
        assert.match(await page.textContent(tid('confirm-trash')), /delete-me\.bin/)
        await shot(page, 'confirm-delete')
        await page.click(tid('confirm-trash-button'))
        await page.waitForSelector(tid('confirm-trash'), { state: 'detached' })
        assert.match(await lastToast(page), /Moved 1 to the Recycle Bin and freed 1\.00 MB/)
        assert.equal(fs.existsSync(path.join(fixture, 'delete-me.bin')), false)
        assert.ok(!(await rowNames(page)).includes('delete-me.bin'))
        await expectStats(page, '631 files')
        assert.match(await page.textContent(tid('details-size')), /^12\.\d MB$/)
    })

    await step('the Delete key works on folders, and Escape cancels', async () => {
        await row(page, '.hidden').click()
        await page.keyboard.press('Delete')
        await page.waitForSelector(tid('confirm-trash'))
        await page.keyboard.press('Escape')
        await page.waitForSelector(tid('confirm-trash'), { state: 'detached' })
        assert.equal(fs.existsSync(path.join(fixture, '.hidden', 'secret.txt')), true)

        await row(page, 'delete-this-folder').click()
        await page.keyboard.press('Delete')
        await page.click(tid('confirm-trash-button'))
        await page.waitForSelector(tid('confirm-trash'), { state: 'detached' })
        assert.equal(fs.existsSync(path.join(fixture, 'delete-this-folder')), false)
        await expectStats(page, '630 files')
    })

    await step('F5 rescans instead of reloading the page', async () => {
        await page.keyboard.press('F5')
        await waitForExplore(page)
        await expectStats(page, '630 files')
        await expectStats(page, '12 folders')
    })

    // ---------------------------------------------------------------------------------------
    console.log('\nSettings and AI analysis')
    // ---------------------------------------------------------------------------------------

    await step('settings list the models installed in Ollama, without embedding models', async () => {
        await page.click(tid('open-settings'))
        await page.waitForSelector(tid('settings'))
        assert.match(await page.textContent(tid('version')), /SpaceScope v\d+\.\d+\.\d+/)
        await page.waitForFunction(sel => document.querySelector(sel)?.textContent?.includes('9.9.9-test'), tid('ollama-status'))
        if ((await page.getAttribute('[role="switch"]', 'aria-checked')) !== 'true') await page.locator('[role="switch"]').first().click()
        await page.waitForSelector(tid('llm-model'))
        // Nothing chosen yet: the app picks the installed model that can use tools
        assert.equal(await page.getAttribute(tid('llm-model'), 'data-value'), '')
        assert.equal(await page.getAttribute(tid('llm-model'), 'data-model'), 'test-llm:1b')
        assert.equal(await page.getAttribute(tid('vlm-model'), 'data-model'), 'test-vlm:2b')
        await shot(page, 'settings')

        await page.click(tid('llm-model'))
        await page.waitForSelector(tid('model-menu'))
        const options = page.locator(`${tid('model-menu')} ${tid('model-option')}`)
        const llm = await options.evaluateAll(els => els.map(el => el.dataset.model))
        assert.deepEqual(llm, ['', 'test-llm:1b', 'test-vlm:2b'], 'automatic first, then what is installed, without embedding models')
        assert.match(await options.nth(0).textContent(), /now test-llm:1b/)
        assert.match(await options.nth(1).textContent(), /Tools.*Reasoning/)
        assert.match(await options.nth(2).textContent(), /Vision/)
        assert.ok(await page.locator(tid('model-suggestion')).count() >= 5, 'models worth downloading are suggested')
        await shot(page, 'model-menu')
        // Escape closes the menu first, the settings stay open
        await page.keyboard.press('Escape')
        await page.waitForSelector(tid('model-menu'), { state: 'detached' })
        assert.ok(await page.isVisible(tid('settings')))

        await page.click(tid('vlm-model'))
        const vlm = await page.locator(`${tid('model-menu')} ${tid('model-option')}`).evaluateAll(els => els.map(el => el.dataset.model))
        assert.deepEqual(vlm, ['', 'test-vlm:2b'], 'only vision models are offered for images')
        await page.keyboard.press('Escape')
    })

    await step('a suggested model is downloaded from the menu and can then be chosen', async () => {
        await page.click(tid('llm-model'))
        const suggestion = page.locator(tid('model-suggestion')).first()
        const name = await suggestion.getAttribute('data-model')
        await suggestion.locator(tid('model-pull')).click()
        await page.waitForSelector(tid('model-pull-progress'))
        await page.waitForSelector(`${tid('model-menu')} ${tid('model-option')}[data-model="${name}"]`, { timeout: 15000 })
        assert.match(await lastToast(page), new RegExp(`${name.replace(/[.]/g, '\\.')} is installed`))
        assert.match(await page.textContent(`${tid('model-option')}[data-model="${name}"]`), /Recommended/)
        assert.deepEqual(ollama.requests.filter(r => r.url === '/api/pull').map(r => r.payload.model), [name])
        // A suggested family now outranks the unknown test model
        assert.equal(await page.getAttribute(tid('llm-model'), 'data-model'), name)
        await page.keyboard.press('Escape')
        await page.keyboard.press('Escape')
        await page.waitForSelector(tid('settings'), { state: 'detached' })
    })

    await step('analysis rates every item and shows why', async () => {
        await page.click(tid('open-settings'))
        await chooseModel(page, 'llm-model', 'test-llm:1b')
        await page.keyboard.press('Escape')
        await page.waitForSelector(tid('settings'), { state: 'detached' })
        await page.click(tid('action-analyze'))
        await page.waitForSelector(tid('ghost-results'), { timeout: 30000 })
        assert.equal(await page.locator(tid('ghost-row')).count(), 9)
        const first = await page.locator(tid('ghost-row')).first().textContent()
        assert.match(first, /cache/, 'the least important item is listed first')
        assert.match(await page.textContent(tid('ghost-results')), /Authored documents that cannot be recreated/)
        await shot(page, 'cleanup-suggestions')
    })

    await step('the model gets the skill, a fact sheet, and deterministic settings', async () => {
        const generate = ollama.requests.filter(r => r.url === '/api/generate').map(r => r.payload)
        assert.ok(generate.length >= 9)
        const forDocuments = generate.find(p => /^Name: documents$/m.test(p.prompt))
        assert.equal(forDocuments.model, 'test-llm:1b')
        assert.match(forDocuments.system, /File importance judgment/)
        assert.match(forDocuments.prompt, /Kind: directory/)
        assert.match(forDocuments.prompt, /<listing>[\s\S]*archive\.bin[\s\S]*<\/listing>/)
        assert.equal(forDocuments.format, 'json')
        assert.equal(forDocuments.options.temperature, 0)
        const forText = generate.find(p => /^Name: 報告 文件\.txt$/m.test(p.prompt))
        assert.match(forText.prompt, /<content>\s*中文檔名/)
    })

    await step('suggested items can be deleted straight from the results', async () => {
        await page.click(tid('select-suggested'))
        assert.match(await page.textContent(tid('trash-selected')), /Delete 1 selected/)
        await page.click(tid('trash-selected'))
        await page.click(tid('confirm-trash-button'))
        await page.waitForSelector(tid('confirm-trash'), { state: 'detached' })
        assert.equal(fs.existsSync(path.join(fixture, 'cache')), false)
        await page.waitForFunction(sel => document.querySelectorAll(sel).length === 8, tid('ghost-row'))
        await page.keyboard.press('Escape')
        await page.waitForSelector(tid('ghost-results'), { state: 'detached' })
        await expectStats(page, '10 files')
    })

    await step('scores appear in the list, the details and the chart colours', async () => {
        assert.equal(await page.locator(tid('legend')).count(), 1)
        assert.match(await row(page, 'documents').textContent(), /90/)
        await row(page, 'documents').click()
        assert.match(await page.textContent(tid('details-analysis')), /Authored documents/)
        await shot(page, 'coloured-by-importance')
        await page.click(tid('toggle-color'))
        assert.equal(await page.locator(tid('legend')).count(), 0)
        await page.click(tid('toggle-color'))
    })

    await step('a second analysis reuses saved results instead of asking the model again', async () => {
        const before = ollama.requests.filter(r => r.url === '/api/generate').length
        await page.keyboard.press('Escape')
        await page.click(tid('action-analyze'))
        await page.waitForSelector(tid('ghost-results'))
        assert.equal(ollama.requests.filter(r => r.url === '/api/generate').length, before)
        await page.keyboard.press('Escape')
    })

    await step('the interface switches to Traditional Chinese', async () => {
        await page.click(tid('open-settings'))
        await page.selectOption(tid('language'), 'zh-TW')
        await page.waitForFunction(sel => document.querySelector(sel)?.textContent?.includes('設定'), tid('settings'))
        await shot(page, 'settings-zh')
        await page.keyboard.press('Escape')
        assert.match(await page.textContent(tid('rescan')), /重新掃描/)
        assert.match(await page.textContent(tid('scan-stats')), /個檔案/)
        await shot(page, 'explore-zh')
    })

    await step('no errors were logged by the page', async () => {
        assert.deepEqual(problems, [])
    })

    await step('closing the window ends the app', async () => {
        assert.equal(await closeApp(app, page), 'clean')
    })
}

// -------------------------------------------------------------------------------------------
console.log('\nRestarting')
// -------------------------------------------------------------------------------------------
{
    const { app, page, problems } = await launchApp({ userData, pick: fixture, env })

    await step('reopens the last folder with language, model and scores remembered', async () => {
        await waitForExplore(page)
        assert.match(await page.textContent(tid('rescan')), /重新掃描/)
        await page.waitForFunction(sel => [...document.querySelectorAll(sel)].some(r => r.textContent.includes('documents') && r.textContent.includes('90')), tid('item-row'))
        await page.click(tid('open-settings'))
        await page.waitForSelector(tid('llm-model'))
        assert.equal(await page.getAttribute(tid('llm-model'), 'data-value'), 'test-llm:1b')
        await page.selectOption(tid('language'), 'en')
        await page.keyboard.press('Escape')
    })

    await step('closing the folder returns to the welcome screen, which remembers it', async () => {
        await page.click(tid('go-home'))
        await page.waitForSelector(tid('welcome'))
        assert.ok((await page.textContent(tid('welcome'))).includes(path.basename(fixture)))
        await shot(page, 'welcome-with-recent')
        assert.deepEqual(problems, [])
        assert.equal(await closeApp(app, page), 'clean')
    })
}
{
    const { app, page } = await launchApp({ userData, pick: fixture, env })

    await step('stays on the welcome screen after the folder was closed; recent folders open with one click', async () => {
        await page.waitForSelector(tid('welcome'))
        await page.locator('.list-row').filter({ hasText: path.basename(fixture) }).click()
        await waitForExplore(page)
        await expectStats(page, '10 files')
        assert.equal(await closeApp(app, page), 'clean')
    })
}
{
    removeDir(fixture)
    const { app, page, problems } = await launchApp({ userData, pick: fixture, env })

    await step('a folder that has disappeared is handled gracefully', async () => {
        await page.waitForSelector(tid('welcome'))
        assert.ok(!(await page.textContent(tid('welcome'))).includes(path.basename(fixture)), 'it is no longer offered as recent')
        await page.click(tid('pick-folder'))
        await page.waitForSelector(tid('toast'))
        assert.match(await lastToast(page), /no longer exists/)
        await page.waitForSelector(tid('welcome'))
        assert.deepEqual(problems, [])
        assert.equal(await closeApp(app, page), 'clean')
    })
}
await ollama.close()

// -------------------------------------------------------------------------------------------
console.log('\nWhen the AI side misbehaves')
// -------------------------------------------------------------------------------------------
{
    const second = createFixture()
    const { app, page } = await launchApp({ pick: second, env: { OLLAMA_HOST: 'http://127.0.0.1:9', SPACESCOPE_E2E_TRASH: trashDir } })

    await step('analysis says so when Ollama is not running', async () => {
        await page.click(tid('pick-folder'))
        await waitForExplore(page)
        await page.click(tid('open-settings'))
        await page.waitForSelector(tid('ollama-status'))
        if ((await page.getAttribute('[role="switch"]', 'aria-checked')) !== 'true') await page.locator('[role="switch"]').first().click()
        await page.keyboard.press('Escape')
        await page.click(tid('action-analyze'))
        await page.waitForSelector(tid('toast'))
        assert.match(await lastToast(page), /Ollama is not running/)
        assert.equal(await closeApp(app, page), 'clean')
    })

    const flaky = await startFakeOllama({ failFor: /^Name: documents$/m })
    const session = await launchApp({ pick: second, env: { OLLAMA_HOST: flaky.url, SPACESCOPE_E2E_TRASH: trashDir } })

    await step('items the model fails on are reported and left unrated, the rest are kept', async () => {
        const p = session.page
        await p.click(tid('pick-folder'))
        await waitForExplore(p)
        await p.click(tid('open-settings'))
        await p.waitForSelector(tid('ollama-status'))
        if ((await p.getAttribute('[role="switch"]', 'aria-checked')) !== 'true') await p.locator('[role="switch"]').first().click()
        await chooseModel(p, 'llm-model', 'test-llm:1b')
        await p.keyboard.press('Escape')
        await p.click(tid('action-analyze'))
        await p.waitForSelector(tid('ghost-results'), { timeout: 30000 })
        assert.match(await lastToast(p), /1 items could not be analyzed/)
        assert.equal(await p.locator(tid('ghost-row')).count(), 10)
        assert.ok(!(await p.locator(tid('ghost-row')).allTextContents()).some(t => t.startsWith('documents')))
        assert.equal(await closeApp(session.app, p), 'clean')
    })

    await flaky.close()
    removeDir(second)
}

// -------------------------------------------------------------------------------------------
console.log('\nAsking the data management expert')
// -------------------------------------------------------------------------------------------
{
    const folder = createFixture()
    const chat = await startFakeOllama()
    const attachDir = makeTempDir('attach')
    const attached = ['sales.csv', 'chart.png', 'scan.pdf'].map(name => path.join(attachDir, name))
    fs.writeFileSync(attached[0], 'month,amount\nJan,10\nFeb,12\n')
    fs.copyFileSync(path.join(PROJECT_ROOT, 'assets', 'icon.png'), attached[1])
    fs.writeFileSync(attached[2], '%PDF-1.7 not really')
    const chatData = makeTempDir('data')
    const chatEnv = { OLLAMA_HOST: chat.url, SPACESCOPE_E2E_TRASH: trashDir, SPACESCOPE_E2E_ATTACH: attached.join('|') }
    const { app, page, problems } = await launchApp({ userData: chatData, pick: folder, env: chatEnv })
    const answer = page.locator(tid('expert-answer')).last()
    const answersDone = (count) => page.waitForFunction(
        ([sel, n]) => document.querySelectorAll(sel).length === n, [`${tid('expert-answer')}[data-status="done"]`, count], { timeout: 15000 })
    const chatCalls = () => chat.requests.filter(r => r.url === '/api/chat').map(r => r.payload)

    await step('the conversation panel is there before a folder is open, and answers without tools', async () => {
        await page.waitForSelector(tid('expert-rail'))
        await page.click(tid('open-expert'))
        await page.waitForSelector(tid('expert'))
        assert.equal(await page.locator(tid('expert-suggestion')).count(), 3)
        assert.match(await page.textContent(tid('expert-model')), /test-llm:1b/, 'the model was chosen automatically')
        await shot(page, 'expert-welcome')
        await page.fill(tid('expert-input'), 'Hello there')
        await page.keyboard.press('Enter')
        await answersDone(1)
        assert.match(await answer.textContent(), /You asked: Hello there/)
        const call = chatCalls().pop()
        assert.ok(!call.tools, 'no scan, no tools')
        assert.match(call.messages[0].content, /No folder is open in SpaceScope/)
    })

    await step('attached files are read and handed to the model; unreadable ones are flagged', async () => {
        await page.click(tid('expert-new'))
        await page.click(tid('expert-attach'))
        await page.waitForFunction(sel => document.querySelectorAll(sel).length === 3, tid('expert-attachment'))
        const chips = page.locator(tid('expert-attachment'))
        assert.deepEqual(await chips.evaluateAll(els => els.map(el => `${el.dataset.kind}:${el.dataset.problem}`)), ['table:', 'image:', 'unsupported:unsupported'])
        assert.equal(await chips.nth(1).locator('img').count(), 1, 'pictures get a small preview')
        await shot(page, 'expert-attachments')
        await page.fill(tid('expert-input'), 'What is in these?')
        await page.keyboard.press('Enter')
        await answersDone(1)
        assert.match(await answer.textContent(), /File sales\.csv starts with: month,amount/)
        assert.equal(await page.locator(tid('expert-sent-attachment')).count(), 3)
        assert.match(await page.locator(tid('expert-step')).first().textContent(), /Looked at chart\.png/)
        const sent = chatCalls().pop().messages.filter(m => m.role === 'user').pop()
        assert.match(sent.content, /<attached-file name="sales\.csv">\nmonth,amount\nJan,10\nFeb,12\n<\/attached-file>/)
        // This model cannot see: the vision model looked at the picture for it
        assert.ok(!sent.images)
        assert.match(sent.content, /chart\.png .*a vision model describes it as: A photo of a colourful chart icon\./)
        assert.match(sent.content, /scan\.pdf .*could not be read/)
        assert.ok(sent.content.endsWith('What is in these?'))
        assert.equal(await page.locator(tid('expert-attachment')).count(), 0, 'the attachments went with the question')
    })

    await step('a model that can see gets the picture itself', async () => {
        await chooseModel(page, 'expert-model', 'test-vlm:2b')
        await page.click(tid('expert-new'))
        await page.click(tid('expert-attach'))
        await page.waitForFunction(sel => document.querySelectorAll(sel).length === 3, tid('expert-attachment'))
        // Remove everything but the picture, and send without typing anything
        await page.locator(tid('expert-attachment')).nth(2).locator('button').click()
        await page.locator(tid('expert-attachment')).nth(0).locator('button').click()
        await page.click(tid('expert-send'))
        await answersDone(1)
        assert.match(await answer.textContent(), /I can see 1 picture/)
        assert.equal(await page.textContent(tid('expert-question')), 'Please analyse what I attached.')
        const sent = chatCalls().pop().messages.filter(m => m.role === 'user').pop()
        assert.equal(sent.images.length, 1)
        assert.ok(sent.images[0].length > 500 && /^\/9j\//.test(sent.images[0]), 'sent as a JPEG')
        await chooseModel(page, 'expert-model', 'test-llm:1b')
        await page.click(tid('expert-close'))
        await page.waitForSelector(tid('expert-rail'))
    })

    await step('the expert opens next to the chart and suggests questions', async () => {
        await page.click(tid('pick-folder'))
        await waitForExplore(page)
        await page.click(tid('rail-new'))
        await page.waitForSelector(tid('expert'))
        assert.equal(await page.locator(tid('expert-suggestion')).count(), 4)
        assert.match(await page.textContent(tid('expert-model')), /test-llm:1b/)
        chat.requests.length = 0
        await shot(page, 'expert-empty')
    })

    await step('a question is answered from the scan: the expert looks things up first', async () => {
        await page.locator(tid('expert-suggestion')).first().click()
        await page.waitForSelector(`${tid('expert-answer')}[data-status="done"]`, { timeout: 15000 })
        assert.equal(await page.textContent(tid('expert-question')), 'What is taking up the most space here?')
        assert.match(await page.locator(tid('expert-step')).first().textContent(), /Looked inside .*spacescope-fixture/)
        assert.match(await answer.textContent(), /media takes the most space/)
        assert.equal(await answer.locator('table').count(), 1, 'tables in answers are drawn as tables')
        assert.equal(await answer.locator('strong').count(), 1)

        // What the model was sent: the guide, a summary of the scan, the tools and the tool result
        const calls = chat.requests.filter(r => r.url === '/api/chat').map(r => r.payload)
        assert.equal(calls.length, 2)
        assert.equal(calls[0].model, 'test-llm:1b')
        assert.match(calls[0].messages[0].content, /You are a data management expert/)
        assert.match(calls[0].messages[0].content, /Scanned folder: .* 632 files and 13 folders/)
        assert.ok(calls[0].tools.some(tool => tool.function.name === 'possible_duplicates'))
        const toolResult = calls[1].messages[calls[1].messages.length - 1]
        assert.equal(toolResult.role, 'tool')
        assert.match(toolResult.content, /media.*5\.49 MB/)
        await shot(page, 'expert-answer')
    })

    await step('a path in an answer is a link that shows the item', async () => {
        await page.locator(tid('expert-path')).first().click()
        assert.equal(await page.textContent(tid('details-name')), 'media')
        assert.ok(await page.isVisible(tid('expert')), 'the conversation stays open')
    })

    await step('typed questions work with Enter, and a long answer can be stopped', async () => {
        await page.fill(tid('expert-input'), 'Is this the second question?')
        await page.keyboard.press('Enter')
        await page.waitForFunction(sel => document.querySelectorAll(sel).length === 2, `${tid('expert-answer')}[data-status="done"]`, { timeout: 15000 })
        assert.equal(await page.locator(tid('expert-question')).count(), 2)

        await page.fill(tid('expert-input'), 'Please be slow')
        await page.keyboard.press('Enter')
        await page.waitForSelector(tid('expert-stop'))
        await page.waitForFunction(sel => [...document.querySelectorAll(sel)].pop()?.textContent?.includes('word3'), tid('expert-answer'))
        await page.click(tid('expert-stop'))
        await page.waitForSelector(`${tid('expert-answer')}[data-status="stopped"]`)
        assert.ok(!(await answer.textContent()).includes('word399'), 'the answer was cut short')
        await page.waitForSelector(tid('expert-send'))
    })

    await step('a model that stops without answering is asked once more', async () => {
        const before = chat.requests.length
        await page.fill(tid('expert-input'), 'Stay quiet')
        await page.keyboard.press('Enter')
        await page.waitForFunction(sel => document.querySelectorAll(sel).length === 3, `${tid('expert-answer')}[data-status="done"]`, { timeout: 15000 })
        assert.match(await answer.textContent(), /You asked: Now write your answer/)
        assert.equal(chat.requests.slice(before).filter(r => r.url === '/api/chat').length, 2)
        // The reminder is not shown, and is gone from what the model sees next time
        assert.equal(await page.locator(tid('expert-question')).count(), 4)
        await page.fill(tid('expert-input'), 'And now?')
        await page.keyboard.press('Enter')
        await page.waitForFunction(sel => document.querySelectorAll(sel).length === 4, `${tid('expert-answer')}[data-status="done"]`, { timeout: 15000 })
        const sent = chat.requests[chat.requests.length - 1].payload.messages.filter(m => m.role === 'user').map(m => m.content)
        assert.ok(!sent.some(content => /Now write your answer/.test(content)))
    })

    await step('the conversation survives closing the panel, and can be started over', async () => {
        await page.keyboard.press('Escape')
        await page.waitForSelector(tid('expert'), { state: 'detached' })
        await page.keyboard.press('Control+e')
        await page.waitForSelector(tid('expert'))
        assert.equal(await page.locator(tid('expert-question')).count(), 5)
        assert.equal(await page.textContent(tid('expert-title')), 'What is taking up the most space here?')
        await page.click(tid('expert-new'))
        await page.waitForSelector(tid('expert-empty'))
    })

    await step('earlier conversations are listed, can be searched, reopened and continued', async () => {
        await page.click(tid('expert-history'))
        await page.waitForSelector(tid('expert-conversations'))
        const rows = page.locator(tid('expert-conversation'))
        await page.waitForFunction(sel => document.querySelectorAll(sel).length === 4, tid('expert-conversation'))
        assert.match(await rows.first().textContent(), /What is taking up the most space here\?.*spacescope-fixture.*10 messages/s)
        assert.match(await rows.nth(1).textContent(), /Please analyse what I attached\./)
        await shot(page, 'expert-history')
        await page.fill(tid('expert-history-search'), 'hello')
        assert.deepEqual((await rows.allTextContents()).map(text => text.slice(0, 11)), ['Hello there'])
        await page.fill(tid('expert-history-search'), 'no such thing')
        await page.waitForSelector(tid('expert-history-empty'))
        await page.fill(tid('expert-history-search'), '')

        await rows.first().locator(tid('expert-conversation-open')).click()
        await page.waitForFunction(sel => document.querySelectorAll(sel).length === 5, tid('expert-question'))
        assert.equal(await page.locator(`${tid('expert-answer')}[data-status="stopped"]`).count(), 1, 'a stopped answer is still shown as stopped')
        assert.equal(await page.locator(`${tid('expert-answer')} table`).count(), 3, 'answers are drawn the way they were')
        await page.fill(tid('expert-input'), 'One more thing')
        await page.keyboard.press('Enter')
        await answersDone(5)
        // The model gets the whole earlier conversation back, tool results included
        const messages = chatCalls().pop().messages
        assert.equal(messages.filter(m => m.role === 'user')[0].content, 'What is taking up the most space here?')
        assert.ok(messages.some(m => m.role === 'tool' && /media/.test(m.content)))
    })

    await step('a conversation can be renamed and deleted; the rest stay', async () => {
        await page.click(tid('expert-history'))
        const rows = page.locator(tid('expert-conversation'))
        await rows.first().hover()
        await rows.first().locator(tid('expert-rename')).click()
        await page.fill(tid('expert-rename-input'), 'Where the space went')
        await page.keyboard.press('Enter')
        await page.waitForFunction(sel => document.querySelector(sel)?.textContent?.includes('Where the space went'), tid('expert-conversation'))
        assert.match(await rows.first().textContent(), /12 messages/)

        await rows.nth(1).hover()
        await rows.nth(1).locator(tid('expert-delete')).click()
        assert.equal(await rows.count(), 4, 'nothing is deleted before the confirmation')
        await page.click(tid('expert-delete-confirm'))
        await page.waitForFunction(sel => document.querySelectorAll(sel).length === 3, tid('expert-conversation'))
        assert.ok(!(await rows.allTextContents()).some(text => text.includes('Please analyse what I attached.')))
        // Deleting the conversation that is open starts a fresh one
        await rows.first().hover()
        await rows.first().locator(tid('expert-delete')).click()
        await page.click(tid('expert-delete-confirm'))
        await page.waitForFunction(sel => document.querySelectorAll(sel).length === 2, tid('expert-conversation'))
        await page.click(tid('expert-history'))
        await page.waitForSelector(tid('expert-empty'))
    })

    await step('a tool call the server cannot read is asked for again, not shown as an error', async () => {
        const before = chat.requests.length
        await page.fill(tid('expert-input'), 'Use a backslash path, twice')
        await page.keyboard.press('Enter')
        await page.waitForSelector(`${tid('expert-answer')}[data-status="done"]`, { timeout: 15000 })
        const text = await answer.textContent()
        assert.match(text, /Corrected after: \{"path":"C\\Again"\}/)
        assert.ok(!text.includes('Half an answer'), 'what was written before the failure is gone')
        assert.equal(chat.requests.slice(before).filter(r => r.url === '/api/chat').length, 3)
        await page.click(tid('expert-new'))
        await page.waitForSelector(tid('expert-empty'))
    })

    await step('asked to go somewhere, the expert navigates the app itself', async () => {
        await page.fill(tid('expert-input'), 'Go to the biggest folder')
        await page.keyboard.press('Enter')
        await page.waitForSelector(`${tid('expert-answer')}[data-status="done"]`, { timeout: 15000 })
        assert.match(await page.locator(tid('expert-step')).last().textContent(), /Went to .*media/)
        assert.match(await answer.textContent(), /Result: Done\. The app now shows the folder .*media/)
        assert.equal(await crumbs(page), 2)
        assert.deepEqual((await rowNames(page)).sort(), ['picture.png', 'video.dat'])
        await shot(page, 'expert-navigated')
    })

    await step('when what is on screen changes, the next question says so to the model', async () => {
        const done = `${tid('expert-answer')}[data-status="done"]`
        const count = await page.locator(done).count()
        await page.fill(tid('expert-input'), 'What about this folder?')
        await page.keyboard.press('Enter')
        await page.waitForFunction(([sel, n]) => document.querySelectorAll(sel).length === n, [done, count + 1], { timeout: 15000 })
        const sent = chatCalls().pop().messages.filter(m => m.role === 'user').pop().content
        assert.match(sent, /^\[SpaceScope: what is on screen has changed since the last message\. The folder open now is .*fixture.*The user is looking inside .*media\./)
        assert.match(sent, /What about this folder\?$/)
        // The note is for the model: the user sees their own words only
        assert.equal((await page.locator(tid('expert-question')).last().textContent()).trim(), 'What about this folder?')

        // Nothing changed before the next question, so nothing is added to it
        await page.fill(tid('expert-input'), 'And its files?')
        await page.keyboard.press('Enter')
        await page.waitForFunction(([sel, n]) => document.querySelectorAll(sel).length === n, [done, count + 2], { timeout: 15000 })
        assert.equal(chatCalls().pop().messages.filter(m => m.role === 'user').pop().content, 'And its files?')
        await page.locator(`${tid('breadcrumbs')} button`).first().click()
    })

    await step('asked to delete, the expert can only propose: declining keeps everything', async () => {
        await page.fill(tid('expert-input'), 'Delete the leftovers')
        await page.keyboard.press('Enter')
        await page.waitForSelector(tid('confirm-trash-button'))
        const dialog = page.locator('[role="dialog"]')
        assert.match(await dialog.textContent(), /delete-me\.bin/)
        assert.match(await dialog.textContent(), /delete-this-folder/)
        await shot(page, 'expert-delete-confirm')
        await dialog.getByRole('button', { name: 'Cancel' }).click()
        await page.waitForFunction(sel => document.querySelectorAll(sel).length === 4, `${tid('expert-answer')}[data-status="done"]`, { timeout: 15000 })
        assert.match(await answer.textContent(), /chose not to delete\. Nothing was changed/)
        assert.ok(fs.existsSync(path.join(folder, 'delete-me.bin')))
        assert.ok(fs.existsSync(path.join(folder, 'delete-this-folder')))
    })

    await step('once the user confirms, the items go to the Recycle Bin and the expert reports it', async () => {
        await page.fill(tid('expert-input'), 'Delete the leftovers')
        await page.keyboard.press('Enter')
        await page.click(tid('confirm-trash-button'))
        await page.waitForFunction(sel => document.querySelectorAll(sel).length === 5, `${tid('expert-answer')}[data-status="done"]`, { timeout: 15000 })
        assert.match(await answer.textContent(), /The user confirmed\. 2 items were moved to the Recycle Bin, freeing 1\.50 MB/)
        assert.ok(!fs.existsSync(path.join(folder, 'delete-me.bin')))
        assert.ok(!fs.existsSync(path.join(folder, 'delete-this-folder')))
        await expectStats(page, '630 files')
        assert.ok(!(await rowNames(page)).includes('delete-me.bin'))
        await page.click(tid('expert-new'))
        await page.waitForSelector(tid('expert-empty'))
    })

    await step('the expert cannot delete parts of an environment or a repository, and the user is warned about their own work', async () => {
        for (const [name, bytes] of [['.venv/Lib/big.dll', 4000], ['.git/pack', 3000], ['runs/last.ckpt', 5000]]) {
            fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true })
            fs.writeFileSync(path.join(folder, name), Buffer.alloc(bytes))
        }
        await page.click(tid('rescan'))
        await waitForExplore(page)
        await page.fill(tid('expert-input'), 'Delete the risky things')
        await page.keyboard.press('Enter')
        await page.waitForSelector(tid('confirm-trash-button'))
        // Only the checkpoint reaches the user, with a warning; the other two were refused outright
        const items = page.locator(tid('trash-item'))
        assert.equal(await items.count(), 1)
        assert.match(await items.first().textContent(), /last\.ckpt.*training checkpoint/)
        assert.equal(await items.first().getAttribute('data-risk'), 'ask')
        assert.match(await page.textContent(tid('trash-warning')), /before you empty the Recycle Bin/)
        await shot(page, 'expert-delete-warning')
        await page.locator('[role="dialog"]').getByRole('button', { name: 'Cancel' }).click()
        await page.waitForSelector(`${tid('expert-answer')}[data-status="done"]`, { timeout: 15000 })
        const told = chat.requests.filter(r => r.url === '/api/chat').pop().payload.messages.pop().content
        assert.match(told, /chose not to delete/)
        assert.match(told, /Refused, not deleted/)
        assert.match(told, /big\.dll: not on its own: one piece of the dependency folder .*\.venv/)
        assert.match(told, /pack: never delete: Git's own data/)
        for (const name of ['.venv/Lib/big.dll', '.git/pack', 'runs/last.ckpt']) assert.ok(fs.existsSync(path.join(folder, name)), name)
    })

    await step('asked to empty the Recycle Bin, the expert opens it and leaves the emptying to the user', async () => {
        await page.fill(tid('expert-input'), 'Empty the recycle bin')
        await page.keyboard.press('Enter')
        await page.waitForFunction(sel => document.querySelectorAll(sel).length === 2, `${tid('expert-answer')}[data-status="done"]`, { timeout: 15000 })
        assert.match(await page.locator(tid('expert-step')).last().textContent(), /Opened the Recycle Bin/)
        assert.match(await answer.textContent(), /The Recycle Bin window is open/)
        for (const name of ['.venv', '.git', 'runs']) fs.rmSync(path.join(folder, name), { recursive: true, force: true })
        await page.click(tid('rescan'))
        await waitForExplore(page)
        await page.click(tid('expert-new'))
        await page.waitForSelector(tid('expert-empty'))
    })

    await step('a model that cannot use tools still answers, from the summary of the scan', async () => {
        await chooseModel(page, 'expert-model', 'test-vlm:2b')
        const before = chat.requests.length
        await page.fill(tid('expert-input'), 'No tools for you')
        await page.keyboard.press('Enter')
        await page.waitForSelector(`${tid('expert-answer')}[data-status="done"]`, { timeout: 15000 })
        assert.match(await answer.textContent(), /You asked: No tools for you/)
        const calls = chat.requests.slice(before).filter(r => r.url === '/api/chat').map(r => r.payload)
        assert.equal(calls.length, 2, 'refused once with tools, then asked again without')
        assert.ok(calls[0].tools?.length && !calls[1].tools)
        assert.match(calls[1].messages[0].content, /Scanned folder: /)
        await page.click(tid('expert-new'))
    })

    await step('when Ollama stops, the expert says so instead of hanging', async () => {
        await chat.close()
        await page.fill(tid('expert-input'), 'Anyone there?')
        await page.keyboard.press('Enter')
        await page.waitForSelector(tid('expert-problem'), { timeout: 15000 })
        assert.match(await page.textContent(tid('expert-problem')), /Ollama is not running/)
        assert.deepEqual(problems.filter(p => !/ERR_CONNECTION_REFUSED/.test(p)), [])
        assert.equal(await closeApp(app, page), 'clean')
    })

    await step('conversations and the open panel are still there after a restart; all can be cleared', async () => {
        const revived = await startFakeOllama()
        const again = await launchApp({ userData: chatData, pick: folder, env: { ...chatEnv, OLLAMA_HOST: revived.url } })
        await waitForExplore(again.page)
        await again.page.waitForSelector(tid('expert'), { timeout: 15000 })
        await again.page.click(tid('expert-history'))
        await again.page.waitForFunction(sel => document.querySelectorAll(sel).length >= 2, tid('expert-conversation'))
        const titles = await again.page.locator(tid('expert-conversation')).allTextContents()
        assert.ok(titles.some(text => text.includes('Hello there')) && titles.some(text => text.includes('What is in these?')))
        await again.page.click(tid('expert-clear'))
        assert.ok(await again.page.locator(tid('expert-conversation')).count() >= 2)
        await again.page.click(tid('expert-clear-confirm'))
        await again.page.waitForSelector(tid('expert-history-empty'))
        assert.equal(await closeApp(again.app, again.page), 'clean')
        await revived.close()
    })

    removeDir(folder)
    removeDir(attachDir)
}

// -------------------------------------------------------------------------------------------
console.log('\nSmall window')
// -------------------------------------------------------------------------------------------
{
    const small = createFixture()
    // The conversation panel is only offered while Ollama is there
    const smallOllama = await startFakeOllama()
    const { app, page } = await launchApp({ pick: small, env: { ...env, OLLAMA_HOST: smallOllama.url, SPACESCOPE_E2E_SIZE: '1024x720' } })

    await step('with the conversation open in a small window, the toolbar and the chart stay in reach', async () => {
        await page.click(tid('pick-folder'))
        await waitForExplore(page)
        await page.click(tid('open-expert'))
        await page.waitForSelector(tid('expert'))
        const panel = await page.locator(tid('expert')).boundingBox()
        const crumb = await page.locator(`${tid('breadcrumbs')} button`).first().boundingBox()
        const chart = await page.locator('svg[role="img"]').first().boundingBox()
        assert.ok(crumb.x >= panel.x + panel.width, 'the path bar is beside the panel, not under it')
        assert.ok(chart.x >= panel.x + panel.width && chart.width >= 200, 'the chart is still there')
        await shot(page, 'small-window-conversation')
        await page.click(tid('rescan'))
        await waitForExplore(page)
        await page.click(tid('expert-close'))
        await page.waitForSelector(tid('expert-rail'))
    })

    await step('double-clicking any visible row opens it, even when the window is short', async () => {
        const before = await page.locator(tid('item-list')).boundingBox()
        await row(page, 'documents').click()
        const after = await page.locator(tid('item-list')).boundingBox()
        assert.deepEqual(after, before, 'selecting an item must not resize the list')
        for (const name of ['cache', 'delete-this-folder', 'nested']) {
            await row(page, name).dblclick()
            await page.waitForFunction(sel => document.querySelectorAll(sel).length === 2, `${tid('breadcrumbs')} button`, { timeout: 5000 })
                .catch(() => { throw new Error(`double-click did not open "${name}"`) })
            await page.locator(`${tid('breadcrumbs')} button`).first().click()
        }
        await shot(page, 'small-window')
        assert.equal(await closeApp(app, page), 'clean')
    })
    await smallOllama.close()
    removeDir(small)
}

// -------------------------------------------------------------------------------------------
console.log('\nWidth of the conversation')
// -------------------------------------------------------------------------------------------
{
    const wide = createFixture()
    const wideData = makeTempDir('data')
    const wideOllama = await startFakeOllama()
    const options = { userData: wideData, pick: wide, env: { ...env, OLLAMA_HOST: wideOllama.url, SPACESCOPE_E2E_SIZE: '1280x820' } }
    const panelWidth = async (page) => Math.round((await page.locator(tid('expert')).boundingBox()).width)
    const dragEdge = async (page, distance) => {
        const edge = await page.locator(tid('expert-resize')).boundingBox()
        const x = edge.x + edge.width / 2
        const y = edge.y + edge.height / 2
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + distance, y, { steps: 8 })
        await page.mouse.up()
    }
    let automatic = 0
    let chosen = 0

    await step('dragging the edge changes the width, within limits that keep the chart in reach', async () => {
        const { app, page } = await launchApp(options)
        await page.click(tid('pick-folder'))
        await waitForExplore(page)
        await page.click(tid('open-expert'))
        await page.waitForSelector(tid('expert'))
        await page.waitForTimeout(300)
        automatic = await panelWidth(page)
        // A small step: the screen of a CI runner is 1024 wide, which leaves room for little more
        await dragEdge(page, 20)
        assert.equal(await panelWidth(page), automatic + 20)
        await shot(page, 'conversation-wider')
        await dragEdge(page, 700)
        const chart = await page.locator('svg[role="img"]').first().boundingBox()
        assert.ok(chart.width >= 200, `the chart is still there (${chart.width})`)
        await shot(page, 'conversation-widest')
        await dragEdge(page, -900)
        assert.equal(await panelWidth(page), 300)
        await page.focus(tid('expert-resize'))
        await page.keyboard.press('ArrowRight')
        chosen = await panelWidth(page)
        assert.equal(chosen, 320)
        await page.click(tid('expert-close'))
        await page.click(tid('open-expert'))
        await page.waitForSelector(tid('expert'))
        assert.equal(await panelWidth(page), chosen, 'folding it away keeps the width')
        await closeApp(app, page)
    })

    await step('the width is still there after a restart, and a double-click resets it', async () => {
        const { app, page } = await launchApp(options)
        await page.waitForSelector(tid('expert'), { timeout: 15000 })
        await page.waitForTimeout(300)
        assert.equal(await panelWidth(page), chosen)
        await page.dblclick(tid('expert-resize'))
        await page.waitForTimeout(100)
        assert.equal(await panelWidth(page), automatic, 'back to the automatic width')
        await closeApp(app, page)
    })
    await wideOllama.close()
    removeDir(wide)
}

// -------------------------------------------------------------------------------------------
console.log('\nScanning again (as on Linux and macOS)')
// -------------------------------------------------------------------------------------------
{
    const again = createFixture()
    const { app, page } = await launchApp({ pick: again, env: { ...env, SPACESCOPE_E2E_QUICK_SCAN: '1' } })
    const reused = async () => Number(/([\d,]+) unchanged/.exec(await page.textContent(tid('scan-reused')))[1].replace(/,/g, ''))

    await step('the first scan of a folder reads everything', async () => {
        await page.click(tid('pick-folder'))
        await waitForExplore(page)
        await expectStats(page, '632 files')
        assert.equal(await page.locator(tid('scan-reused')).count(), 0)
    })

    await step('scanning again reuses the folders nothing happened in, and says so', async () => {
        // A folder changed in the two seconds before a scan is not trusted by the next one
        await page.waitForTimeout(2300)
        await page.keyboard.press('F5')
        await waitForExplore(page)
        await page.keyboard.press('F5')
        await waitForExplore(page)
        await page.waitForSelector(tid('scan-reused'))
        // All of them but the one empty folder, which costs nothing to read
        assert.equal(await reused(), 12)
        await expectStats(page, '632 files')
        await expectStats(page, '13 folders')
        assert.match(await page.getAttribute(tid('rescan'), 'title'), /hold Shift to read everything/)
    })

    await step('what changed on disk is found, and only its folder is read again', async () => {
        fs.writeFileSync(path.join(again, 'media', 'extra.bin'), Buffer.alloc(4096))
        fs.rmSync(path.join(again, 'delete-me.bin'))
        fs.mkdirSync(path.join(again, 'brand-new'))
        fs.writeFileSync(path.join(again, 'brand-new', 'file.bin'), Buffer.alloc(10))
        await page.click(tid('rescan'))
        await waitForExplore(page)
        await expectStats(page, '633 files')
        await expectStats(page, '14 folders')
        // Everything but the top folder, "media", the new folder and the empty one
        assert.equal(await reused(), 10)
        const names = await rowNames(page)
        assert.ok(names.includes('brand-new') && !names.includes('delete-me.bin'))
    })

    await step('Shift+F5 reads every folder again', async () => {
        await page.keyboard.press('Shift+F5')
        await waitForExplore(page)
        await expectStats(page, '633 files')
        assert.equal(await page.locator(tid('scan-reused')).count(), 0)
        assert.equal(await closeApp(app, page), 'clean')
    })
    removeDir(again)
}

// -------------------------------------------------------------------------------------------
console.log('\nUpdating from inside the app')
// -------------------------------------------------------------------------------------------
{
    // The updater is replaced by a stand-in that "finds" and "downloads" version 9.9.9
    const { app, page, problems } = await launchApp({ env: { ...env, SPACESCOPE_E2E_UPDATE: '9.9.9' } })
    const control = page.locator(tid('update-control')).first()

    await step('a new version downloads in the background and shows its progress', async () => {
        await page.waitForSelector(`${tid('update-control')}[data-stage="downloading"]`)
        assert.match(await control.textContent(), /Downloading v9\.9\.9 · \d+%/)
        await shot(page, 'update-downloading')
    })

    await step('once downloaded, one click installs it and the app closes for the installer', async () => {
        await page.waitForSelector(`${tid('update-control')}[data-stage="ready"]`)
        assert.equal(await control.textContent(), 'Restart to update to v9.9.9')
        await page.click(tid('open-settings'))
        assert.equal(await page.locator(`${tid('settings')} ${tid('update-control')}`).textContent(), 'Restart to update to v9.9.9')
        await shot(page, 'update-ready')
        await page.keyboard.press('Escape')
        const child = app.process()
        const exited = new Promise(resolve => child.once('exit', resolve))
        await control.click()
        await page.waitForSelector(`${tid('update-control')}[data-stage="installing"]`).catch(() => { /* already gone */ })
        await Promise.race([exited, new Promise((_, reject) => setTimeout(() => reject(new Error('the app did not quit to install')), 10000))])
        assert.deepEqual(problems, [])
    })
}

removeDir(userData)
removeDir(trashDir)

console.log(`\n${passed} passed, ${failures.length} failed. Screenshots: ${path.relative(PROJECT_ROOT, RESULTS)}`)
process.exit(failures.length ? 1 : 0)
