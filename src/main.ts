import './styles.css'
import { initState, setState, subscribe } from './state'
import { fitToService, mountMap } from './ui/map'
import { mountPanel } from './ui/panel'
import { hideIntro, mountIntro } from './ui/intro'
import { confirmLoadSample } from './ui/loadSample'
import { emptyService, loadDraft, saveDraft } from './draft'
import { SHARE_BROKEN_TEXT, decodeShare, isShareHash } from './shareLink'

const app = document.getElementById('app')!
app.innerHTML = `
  <div class="layout">
    <div class="map-wrap">
      <div id="map" class="map" role="application" aria-label="地図"></div>
      <div id="map-overlay" class="map-overlay"></div>
    </div>
    <div id="panel" class="panel"></div>
  </div>
  <div id="intro" class="intro" hidden></div>
`

// 前回の入力があれば続きから（この端末の localStorage）。無ければ白紙
const draft = loadDraft()
initState({
  service: draft?.service ?? emptyService(),
  activeArea: draft?.activeArea ?? 0,
  mapMode: 'none',
  draftPolygon: [],
  issues: null,
})
subscribe((s) => saveDraft(s.service, s.activeArea))
mountMap(document.getElementById('map')!)
mountPanel(document.getElementById('panel')!, document.getElementById('map-overlay')!)
mountIntro(document.getElementById('intro')!)

// マイページの「← 作成画面に戻る」から来たとき（index.html#back）：最初の画面（使い方）は出さずに、続きの入力をそのまま見せる。
// 入力は、上で読んだ自動保存（draft）のもの。# の後ろは消しておく（読み込み直したときは、いつもどおり最初の画面から）
if (location.hash === '#back') {
  hideIntro()
  history.replaceState(null, '', location.pathname + location.search)
}

// index.html#d=… で開かれたとき：リンクに入っている入力（src/shareLink.ts）を読み込んで、続きから直せるようにする
if (isShareHash(location.hash)) void loadFromLink()
// 開いたまま、# の後ろにリンク（#d=…）を貼られたときも同じ
window.addEventListener('hashchange', () => {
  if (isShareHash(location.hash)) void loadFromLink()
})

async function loadFromLink(): Promise<void> {
  const sv = await decodeShare(location.hash)
  if (!sv) {
    window.alert(`${SHARE_BROKEN_TEXT}。`)
    return
  }
  // いまの入力がある場合は、消してよいか先に聞く（見本を読み込むときと同じ確認）。やめたら、いまの入力のまま
  if (!confirmLoadSample()) return
  setState({ service: sv, activeArea: 0, draftPolygon: [], mapMode: 'none', issues: null })
  fitToService()
  hideIntro()
  // 読み込んだら、# の後ろを消す（このあと直した内容を、開き直したときに、リンクの中身で上書きしないように）
  history.replaceState(null, '', location.pathname + location.search)
}
