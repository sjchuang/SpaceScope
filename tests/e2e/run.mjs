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
        const llm = await page.locator(`${tid('llm-model')} option`).allTextContents()
        const vlm = await page.locator(`${tid('vlm-model')} option`).allTextContents()
        assert.ok(llm.some(o => o.startsWith('test-llm:1b')) && llm.some(o => o.startsWith('test-vlm:2b')))
        assert.ok(!llm.some(o => o.includes('embed')), 'embedding models cannot judge files')
        assert.ok(llm[0].includes('not installed'), 'the saved model is flagged when it is not installed')
        assert.ok(vlm.filter(o => !o.includes('not installed')).every(o => o.startsWith('test-vlm')), 'only vision models are offered for images')
        await shot(page, 'settings')
        await page.keyboard.press('Escape')
        await page.waitForSelector(tid('settings'), { state: 'detached' })
    })

    await step('analysis explains what is wrong when the chosen model is not installed', async () => {
        await page.keyboard.press('Escape')
        await page.click(tid('action-analyze'))
        await page.waitForSelector(tid('toast'))
        assert.match(await lastToast(page), /is not installed in Ollama/)
        assert.equal(await page.locator(tid('ghost-results')).count(), 0)
    })

    await step('analysis rates every item and shows why', async () => {
        await page.click(tid('open-settings'))
        await page.selectOption(tid('llm-model'), 'test-llm:1b')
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
        assert.equal(await page.inputValue(tid('llm-model')), 'test-llm:1b')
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
        await p.selectOption(tid('llm-model'), 'test-llm:1b')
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
    const { app, page, problems } = await launchApp({ pick: folder, env: { OLLAMA_HOST: chat.url, SPACESCOPE_E2E_TRASH: trashDir } })
    const answer = page.locator(tid('expert-answer')).last()

    await step('the expert opens next to the chart and suggests questions', async () => {
        await page.click(tid('pick-folder'))
        await waitForExplore(page)
        await page.click(tid('open-settings'))
        await page.waitForSelector(tid('ollama-status'))
        if ((await page.getAttribute('[role="switch"]', 'aria-checked')) !== 'true') await page.locator('[role="switch"]').first().click()
        await page.selectOption(tid('llm-model'), 'test-llm:1b')
        await page.keyboard.press('Escape')
        await page.click(tid('open-expert'))
        await page.waitForSelector(tid('expert'))
        assert.equal(await page.locator(tid('expert-suggestion')).count(), 4)
        assert.match(await page.textContent(tid('expert-model')), /test-llm:1b/)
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
        await page.waitForFunction(sel => document.querySelectorAll(sel).length === 2, `${tid('expert-answer')}[data-status="done"]`, { timeout: 15000 })
        assert.match(await answer.textContent(), /chose not to delete\. Nothing was changed/)
        assert.ok(fs.existsSync(path.join(folder, 'delete-me.bin')))
        assert.ok(fs.existsSync(path.join(folder, 'delete-this-folder')))
    })

    await step('once the user confirms, the items go to the Recycle Bin and the expert reports it', async () => {
        await page.fill(tid('expert-input'), 'Delete the leftovers')
        await page.keyboard.press('Enter')
        await page.click(tid('confirm-trash-button'))
        await page.waitForFunction(sel => document.querySelectorAll(sel).length === 3, `${tid('expert-answer')}[data-status="done"]`, { timeout: 15000 })
        assert.match(await answer.textContent(), /The user confirmed\. Moved to the Recycle Bin, freeing 1\.50 MB/)
        assert.ok(!fs.existsSync(path.join(folder, 'delete-me.bin')))
        assert.ok(!fs.existsSync(path.join(folder, 'delete-this-folder')))
        await expectStats(page, '630 files')
        assert.ok(!(await rowNames(page)).includes('delete-me.bin'))
        await page.click(tid('expert-new'))
        await page.waitForSelector(tid('expert-empty'))
    })

    await step('a model that cannot use tools still answers, from the summary of the scan', async () => {
        await page.click(tid('open-settings'))
        await page.waitForSelector(tid('ollama-status'))
        await page.selectOption(tid('llm-model'), 'test-vlm:2b')
        await page.keyboard.press('Escape')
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

    removeDir(folder)
}

// -------------------------------------------------------------------------------------------
console.log('\nSmall window')
// -------------------------------------------------------------------------------------------
{
    const small = createFixture()
    const { app, page } = await launchApp({ pick: small, env: { ...env, SPACESCOPE_E2E_SIZE: '1024x720' } })

    await step('double-clicking any visible row opens it, even when the window is short', async () => {
        await page.click(tid('pick-folder'))
        await waitForExplore(page)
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
    removeDir(small)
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
