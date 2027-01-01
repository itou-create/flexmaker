import './styles.css'
import { getState, initState, setState, subscribe } from './state'
import { fitToAll, fitToService, mountMap } from './ui/map'
import { mountPanel, refreshPanel } from './ui/panel'
import { hideIntro, isIntroOpen, mountIntro, refreshIntro, setIntroMessage } from './ui/intro'
import { clearImportNotice, mountImportFlex } from './ui/importFlex'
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
// 「既存の Flex を読み込む」（zip を選ぶ・落とすと、作成画面に入る）
mountImportFlex({ introOpen: isIntroOpen, closeIntro: hideIntro, introMessage: setIntroMessage, refreshPanel })

// マイページや住民ページ（プレビュー）の「← 作成画面に戻る」から来たとき（index.html#back）：最初の画面（使い方）は出さずに、
// 続きの入力をそのまま見せる（サンプルを見ていたときも同じ）。
// 入力は、上で読んだ自動保存（draft）のもの。# の後ろは消しておく（読み込み直したときは、いつもどおり最初の画面から）
if (location.hash === '#back') {
  hideIntro()
  history.replaceState(null, '', location.pathname + location.search)
}

// ブラウザの「戻る」「進む」で、前に開いていた作成画面が、読み込み直さずに、離れたときの姿のまま出てきたとき：
// 画面が持っている入力は、離れたときのもの。離れているあいだに、あとから開いた作成画面やマイページで入力が変わっていたら、
// この端末に自動保存してある新しいほうを読み直す（古い画面の入力で、新しい入力を上書きしないため）
window.addEventListener('pageshow', (e) => {
  if (!e.persisted) return
  // 「住民ページで見る」で離れるときに付けた印（#back。src/ui/panel.ts）が残っていたら消す
  if (location.hash === '#back') history.replaceState(null, '', location.pathname + location.search)
  const saved = loadDraft()
  const sv = saved?.service ?? emptyService()
  if (JSON.stringify(sv) === JSON.stringify(getState().service)) return
  clearImportNotice()
  setState({ service: sv, activeArea: saved?.activeArea ?? 0, mapMode: 'none', draftPolygon: [], issues: null })
  fitToAll()
  refreshIntro()
})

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
  clearImportNotice()
  setState({ service: sv, activeArea: 0, draftPolygon: [], mapMode: 'none', issues: null })
  fitToService()
  hideIntro()
  // 読み込んだら、# の後ろを消す（このあと直した内容を、開き直したときに、リンクの中身で上書きしないように）
  history.replaceState(null, '', location.pathname + location.search)
}
