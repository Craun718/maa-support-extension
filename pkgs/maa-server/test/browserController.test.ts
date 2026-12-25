import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  type ControllerRuntime,
  type Interface,
  type InterfaceConfig,
  buildControllerRuntime
} from '@nekosu/maa-pipeline-manager/logic'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))

// maa.ts 依赖无扩展名的相对导入，node 无法直接加载，因此先打包再导入
const bundleDir = await mkdtemp(path.join(os.tmpdir(), 'maa-server-browser-controller-'))
const bundleFile = path.join(bundleDir, 'maa.mjs')
const bundleResult = await build({
  absWorkingDir: packageRoot,
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"
  },
  entryPoints: [path.join(packageRoot, 'src/maa.ts')],
  bundle: true,
  format: 'esm',
  logLevel: 'silent',
  outfile: bundleFile,
  platform: 'node',
  target: 'node24'
})
assert.equal(bundleResult.errors.length, 0)
const { updateCtrl, findBrowserPages } = (await import(pathToFileURL(bundleFile).href)) as {
  updateCtrl: (runtime: ControllerRuntime) => Promise<boolean>
  findBrowserPages: (connection: maa.BrowserConnection) => Promise<unknown[]>
}
after(() => {
  rmSync(bundleDir, { recursive: true, force: true })
})

const testConstants = {
  Win32ScreencapMethod: { GDI: '1' },
  Win32InputMethod: { Seize: '1' },
  GamepadType: { Xbox360: '0' },
  LinuxScreencapMethod: { Wlr: '1', ExtImage: '2', PipeWire: '4' },
  LinuxInputMethod: { Wlr: '1', UInput: '2', Libei: '4' },
  IOSScreencapMethod: { Stream: '1', ScreenshotService: '2', All: '3', Default: '3' },
  IOSConnectionMethod: { Auto: 0, USB: 1, WiFi: 2 },
  MacOSScreencapMethod: { ScreenCaptureKit: '1' },
  MacOSInputMethod: { GlobalEvent: '1', PostToPid: '2' },
  BrowserConnectionMode: { Attach: 0, Launch: 1, Endpoint: 2 },
  BrowserInputMethod: { Mouse: '1', Touch: '2', Default: '1' }
} as unknown as Parameters<typeof buildControllerRuntime>[2]

type FakeMaaOptions = {
  pages?: unknown[]
  supported?: boolean
  throwOnFind?: boolean
}

function setupFakeMaa({ pages = [], supported = true, throwOnFind = false }: FakeMaaOptions = {}) {
  const createdBrowser: unknown[][] = []
  const findCalls: unknown[] = []

  class BrowserController {
    static async find(connection: unknown) {
      findCalls.push(connection)
      if (throwOnFind) {
        throw new Error('CDP unreachable')
      }
      return pages
    }

    connected = true

    constructor(...args: unknown[]) {
      createdBrowser.push(args)
    }

    add_sink(_callback: unknown) {}
    post_connection() {
      return { wait: async () => {} }
    }
    destroy() {}
  }

  const fakeMaa = supported
    ? {
        BrowserConnectionMode: { Attach: 0, Launch: 1, Endpoint: 2 },
        BrowserInputMethod: { Mouse: '1', Touch: '2', Default: '1' },
        BrowserController
      }
    : {}

  ;(globalThis as { maa?: unknown }).maa = fakeMaa
  return { createdBrowser, findCalls }
}

test('Browser Attach runtime defaults to Attach/Mouse and passes user_data_dir', () => {
  const iface: Interface = {
    controller: [{ name: 'web', type: 'Browser' }]
  }
  const config: InterfaceConfig = {
    controller: 'web',
    browser: { target_id: 'page-1', user_data_dir: '/tmp/profile' }
  }
  const runtime = buildControllerRuntime(iface, config, testConstants)
  assert.notEqual(typeof runtime, 'string')
  if (typeof runtime === 'string' || runtime.type !== 'browser') {
    assert.fail('expected browser runtime')
  }
  assert.deepEqual(runtime.args, ['page-1', { mode: 0, user_data_dir: '/tmp/profile' }, '1'])
})

test('Browser Attach runtime requires target_id', () => {
  const iface: Interface = {
    controller: [{ name: 'web', type: 'Browser' }]
  }
  const runtime = buildControllerRuntime(iface, { controller: 'web' }, testConstants)
  assert.equal(typeof runtime, 'string')
})

test('Browser Endpoint runtime prefers config.browser.endpoint over interface metadata', () => {
  const iface: Interface = {
    controller: [
      {
        name: 'web',
        type: 'Browser',
        browser: {
          connection: 'Endpoint',
          input: 'Touch',
          endpoint: 'http://127.0.0.1:9222'
        }
      }
    ]
  }
  const config: InterfaceConfig = {
    controller: 'web',
    browser: {
      target_id: 'page-2',
      endpoint: 'http://127.0.0.1:9333'
    }
  }
  const runtime = buildControllerRuntime(iface, config, testConstants)
  assert.notEqual(typeof runtime, 'string')
  if (typeof runtime === 'string' || runtime.type !== 'browser') {
    assert.fail('expected browser runtime')
  }
  assert.deepEqual(runtime.args, ['page-2', { mode: 2, endpoint: 'http://127.0.0.1:9333' }, '2'])
})

test('Browser Endpoint runtime fails without endpoint', () => {
  const iface: Interface = {
    controller: [
      {
        name: 'web',
        type: 'Browser',
        browser: { connection: 'Endpoint' }
      }
    ]
  }
  const config: InterfaceConfig = {
    controller: 'web',
    browser: { target_id: 'page-2' }
  }
  const runtime = buildControllerRuntime(iface, config, testConstants)
  assert.equal(typeof runtime, 'string')
})

test('Browser Launch runtime passes url, headless, viewport and local overrides', () => {
  const iface: Interface = {
    controller: [
      {
        name: 'web',
        type: 'Browser',
        browser: {
          connection: 'Launch',
          url: 'https://example.com',
          headless: true,
          width: 1280,
          height: 720
        }
      }
    ]
  }
  const config: InterfaceConfig = {
    controller: 'web',
    browser: {
      executable: '/usr/bin/chromium',
      user_data_dir: '/tmp/browser-data'
    }
  }
  const runtime = buildControllerRuntime(iface, config, testConstants)
  assert.notEqual(typeof runtime, 'string')
  if (typeof runtime === 'string' || runtime.type !== 'browser') {
    assert.fail('expected browser runtime')
  }
  assert.deepEqual(runtime.args, [
    '',
    {
      mode: 1,
      url: 'https://example.com',
      executable: '/usr/bin/chromium',
      user_data_dir: '/tmp/browser-data',
      headless: true,
      width: 1280,
      height: 720
    },
    '1'
  ])
})

test('Browser Launch runtime rejects missing url and unpaired/invalid viewport', () => {
  const noUrl: Interface = {
    controller: [{ name: 'web', type: 'Browser', browser: { connection: 'Launch' } }]
  }
  assert.equal(typeof buildControllerRuntime(noUrl, { controller: 'web' }, testConstants), 'string')

  const onlyWidth: Interface = {
    controller: [
      {
        name: 'web',
        type: 'Browser',
        browser: { connection: 'Launch', url: 'https://example.com', width: 1280 }
      }
    ]
  }
  assert.equal(
    typeof buildControllerRuntime(onlyWidth, { controller: 'web' }, testConstants),
    'string'
  )

  const outOfRange: Interface = {
    controller: [
      {
        name: 'web',
        type: 'Browser',
        browser: { connection: 'Launch', url: 'https://example.com', width: 0, height: 720 }
      }
    ]
  }
  assert.equal(
    typeof buildControllerRuntime(outOfRange, { controller: 'web' }, testConstants),
    'string'
  )
})

test('updateCtrl creates BrowserController and degrades cleanly on older MaaFramework', async () => {
  const runtime: ControllerRuntime = {
    name: 'web',
    type: 'browser',
    args: ['page-1', { mode: 0 }, '1']
  }

  setupFakeMaa({ supported: false })
  assert.equal(await updateCtrl(runtime), false)

  const fake = setupFakeMaa({ supported: true })
  assert.equal(await updateCtrl(runtime), true)
  assert.deepEqual(fake.createdBrowser[0], ['page-1', { mode: 0 }, '1'])
})

test('findBrowserPages returns pages and degrades to empty array on unsupported or error', async () => {
  setupFakeMaa({ supported: false })
  assert.deepEqual(await findBrowserPages({ mode: 0 }), [])

  const fake = setupFakeMaa({
    pages: [['id-1', 'Example', 'https://example.com']]
  })
  assert.deepEqual(await findBrowserPages({ mode: 2, endpoint: 'http://127.0.0.1:9222' }), [
    ['id-1', 'Example', 'https://example.com']
  ])
  assert.deepEqual(fake.findCalls[0], { mode: 2, endpoint: 'http://127.0.0.1:9222' })

  setupFakeMaa({ throwOnFind: true })
  assert.deepEqual(await findBrowserPages({ mode: 0 }), [])
})
