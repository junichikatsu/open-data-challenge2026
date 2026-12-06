import { Hono } from 'hono'
import { basicAuthGuard } from '../middleware/basic-auth'
import { sendAsset } from '../static'

/**
 * 静的ファイルの同一オリジン配信。
 * ★ 画面を増やすときは src/static.ts の STATIC_ASSET_NAMES と build.mjs の STATIC_ASSETS にも足す。
 *   HTML は必ず同じ階層（/foo.html）に置く。相対パスの CSS / JS がトリガーのパス配下に解決される。
 */
export function staticRoutes(): Hono {
  const r = new Hono()
  const guard = basicAuthGuard()

  r.get('/', guard, (c) => {
    const path = c.req.path
    // /myapp → /myapp/ にしないと href="styles.css" がトリガーの外（/styles.css）に解決される（pitfalls 3）
    // ※ enebular の本番では、スラッシュなしはゲートウェイが 404 を返して、ここまで届かない（2026-12-03 確認）。
    //   ローカル起動とゲートウェイの挙動が変わったときの保険。URL は末尾スラッシュ付きで案内する
    if (!path.endsWith('/')) return c.redirect(`${path}/`, 302)
    return sendAsset(c, 'index.html')
  })
  r.get('/index.html', guard, (c) => sendAsset(c, 'index.html'))

  // CSS / JS には掛けない（HTML から辿るため）
  r.get('/styles.css', (c) => sendAsset(c, 'styles.css'))
  r.get('/app.js', (c) => sendAsset(c, 'app.js'))

  return r
}
