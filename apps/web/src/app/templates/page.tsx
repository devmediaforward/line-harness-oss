'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { api } from '@/lib/api'
import Header from '@/components/layout/header'
import FlexPreviewComponent from '@/components/flex-preview'
import CcPromptButton from '@/components/cc-prompt-button'
import ImageUploader, { type ImageUploaderValue } from '@/components/shared/image-uploader'

interface Template {
  id: string
  name: string
  category: string
  messageType: string
  messageContent: string
  usageCount: number
  createdAt: string
  updatedAt: string
}

interface TemplateDetail {
  id: string
  name: string
  category: string
  messageType: string
  messageContent: string
  usedBy: {
    autoReplies: Array<{ id: string; keyword: string; matchType: 'exact' | 'contains'; lineAccountId: string | null }>
    automations: Array<{ id: string; name: string; eventType: string }>
  }
  createdAt: string
  updatedAt: string
}

type TypeFilter = 'all' | 'text' | 'flex' | 'image' | 'unused'

const messageTypeLabels: Record<string, string> = {
  text: 'テキスト',
  image: '画像',
  flex: 'Flex',
  carousel: 'Carousel',
}

const typeBadgeColor: Record<string, string> = {
  text: 'bg-gray-100 text-gray-700',
  flex: 'bg-purple-100 text-purple-700',
  image: 'bg-blue-100 text-blue-700',
  carousel: 'bg-amber-100 text-amber-700',
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString('ja-JP', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

// 詳細パネルで選べる種別 (新規作成フォームと同じ 3 種)
const editableTypes: string[] = ['text', 'flex', 'image']

// 画像テンプレートの中身 ({ originalContentUrl, previewImageUrl } の JSON) を読む。読めなければ null。
function parseLineImage(content: string): { originalContentUrl: string; previewImageUrl: string } | null {
  try {
    const parsed = JSON.parse(content) as { originalContentUrl?: unknown; previewImageUrl?: unknown } | null
    if (parsed && typeof parsed.originalContentUrl === 'string' && parsed.originalContentUrl) {
      return {
        originalContentUrl: parsed.originalContentUrl,
        previewImageUrl:
          typeof parsed.previewImageUrl === 'string' && parsed.previewImageUrl
            ? parsed.previewImageUrl
            : parsed.originalContentUrl,
      }
    }
  } catch { /* JSON ではない */ }
  return null
}

function isHttpsUrl(value: string): boolean {
  if (!value.startsWith('https://')) return false
  try {
    return new URL(value).hostname !== ''
  } catch {
    return false
  }
}

// 画像の中身を、送る側がそのまま使える形 ({ originalContentUrl, previewImageUrl } の両方入り) に整える。
// チェックした値と保存する値をそろえるため、画像の保存は必ずこれを通す。
function normalizeImageContent(content: string): string {
  const img = parseLineImage(content)
  return img ? JSON.stringify(img) : content
}

// 配信のときに {{#if_ref}}…{{/if_ref}} / {{#if_metadata.KEY}}…{{/if_metadata.KEY}} を
// 展開したあとの Flex を、全部残す場合と全部消す場合の 2 通りで作る (worker の expandVariables と同じ置き換え)。
// 閉じていない条件ブロックがあれば null。
function flexAfterConditionals(content: string): string[] | null {
  if (!/\{\{[#/]if_/.test(content)) return [content]
  const block = /\{\{#(if_ref|if_metadata\.[^}]+)\}\}([\s\S]*?)\{\{\/\1\}\}/g
  const kept = content.replace(block, '$2')
  const removed = content.replace(block, '')
  if (/\{\{[#/]if_/.test(kept) || /\{\{[#/]if_/.test(removed)) return null
  const fixCommas = (s: string) => s.replace(/,\s*,/g, ',').replace(/\[\s*,/g, '[').replace(/,\s*\]/g, ']')
  return [fixCommas(kept), fixCommas(removed)]
}

function isFlexContents(json: string): boolean {
  try {
    const parsed = JSON.parse(json) as { type?: unknown } | null
    return !!parsed && typeof parsed === 'object' && !Array.isArray(parsed) && (parsed.type === 'bubble' || parsed.type === 'carousel')
  } catch {
    return false
  }
}

// 保存する前の中身のチェック。送る側 (buildMessage) は画像や Flex の JSON が読めないと
// 中身の文字をそのままテキストで送ってしまうので、種別と中身が合わない状態では保存させない。
// strictFlex: 種別を Flex に変えたとき・新規作成のときだけ Flex の形を確かめる (既存の Flex の
// 編集は今までどおり)。noConditionals: オートメーションで使われている (条件ブロックを展開せずに送る) とき。
function validateContent(type: string, content: string, strictFlex: boolean, noConditionals = false): string | null {
  if (type === 'image') {
    const img = parseLineImage(content)
    if (!img) return '画像を選んでください'
    if (!isHttpsUrl(img.originalContentUrl) || !isHttpsUrl(img.previewImageUrl)) {
      return '画像の URL は https:// で始まる正しい URL にしてください'
    }
    return null
  }
  if (!content.trim()) return '内容を空にはできません'
  if (type === 'flex' && strictFlex) {
    const expanded = flexAfterConditionals(content)
    if (!expanded) return 'Flex の条件ブロック ({{#if_…}} … {{/if_…}}) が閉じていません'
    // オートメーションは展開前のまま、自動返信・シナリオは展開後で送るので、共用なら両方とも確かめる
    const variants = noConditionals ? [content, ...expanded] : expanded
    if (!variants.every(isFlexContents)) {
      return 'Flex の JSON が正しくありません ("type": "bubble" か "carousel" の形にしてください)'
    }
  }
  return null
}

const ccPrompts = [
  {
    title: 'テンプレート作成',
    prompt: `新しいメッセージテンプレートの作成をサポートしてください。
1. 用途別（挨拶、キャンペーン、通知、フォローアップ）のテンプレート文例を提案
2. テキスト・Flexメッセージそれぞれの効果的な使い方
3. カテゴリ分類と命名規則のベストプラクティス
手順を示してください。`,
  },
]

export default function TemplatesPage() {
  const [templates, setTemplates] = useState<Template[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [showCreate, setShowCreate] = useState(false)
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all')
  const [form, setForm] = useState({ name: '', category: 'general', messageType: 'text', messageContent: '' })
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')

  // Drawer
  const [drawerId, setDrawerId] = useState<string | null>(null)
  const [drawerData, setDrawerData] = useState<TemplateDetail | null>(null)
  const [scenarioStepUsages, setScenarioStepUsages] = useState<Array<{
    scenarioId: string
    scenarioName: string
    stepId: string
    stepOrder: number
  }>>([])
  const [drawerLoading, setDrawerLoading] = useState(false)
  const [drawerError, setDrawerError] = useState<string | null>(null)
  const [editContent, setEditContent] = useState<string | null>(null)
  const [editName, setEditName] = useState<string | null>(null)
  const [editType, setEditType] = useState<string | null>(null)
  const [editError, setEditError] = useState('')
  const [savingEdit, setSavingEdit] = useState(false)
  const [usagesFailed, setUsagesFailed] = useState(false)
  // 編集のひと区切りの番号。パネルを開き直す・種別を変える・キャンセル・保存完了で進める。
  // 画像アップロードや保存のように後から結果が返る処理は、始めたときの番号が今と同じときだけ反映する
  // (種別を戻した後や別のテンプレートを開いた後に、古い結果で下書きや表示を書き換えないため)。
  // editSessionRef が今の番号 (非同期の結果の照合用)、editSession は描画用の写し。
  const [editSession, setEditSession] = useState(0)
  const editSessionRef = useRef(0)
  // 保存の途中か (画像アップローダーの結果を保存中は受け付けないため。state だと古い描画の値を見るので ref)
  const savingEditRef = useRef(false)
  const nextEditSession = () => {
    editSessionRef.current += 1
    setEditSession(editSessionRef.current)
  }

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await api.templates.list()
      if (res.success) {
        setTemplates(res.data)
      } else {
        setError(res.error)
      }
    } catch {
      setError('テンプレートの読み込みに失敗しました。')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  // Drawer fetch
  useEffect(() => {
    if (!drawerId) { setDrawerData(null); setDrawerError(null); setScenarioStepUsages([]); setUsagesFailed(false); return }
    let cancelled = false
    setDrawerLoading(true)
    setDrawerError(null)
    setDrawerData(null)
    setScenarioStepUsages([])
    setUsagesFailed(false)
    Promise.all([
      api.templates.get(drawerId),
      api.templates.usages(drawerId).catch(() => null),
    ]).then(([detailRes, usagesRes]) => {
      if (cancelled) return
      if (detailRes.success && detailRes.data) {
        setDrawerData(detailRes.data)
      } else {
        setDrawerError((detailRes as { error?: string }).error ?? '読み込みに失敗しました')
      }
      if (usagesRes && usagesRes.success) {
        setScenarioStepUsages(usagesRes.data.scenarioSteps)
      } else {
        // シナリオでの使用箇所が分からない (0 件とは限らない)
        setUsagesFailed(true)
      }
    }).catch((err) => {
      if (cancelled) return
      setDrawerError(err instanceof Error ? err.message : String(err))
    }).finally(() => {
      if (!cancelled) setDrawerLoading(false)
    })
    return () => { cancelled = true }
  }, [drawerId])

  // reset edits when drawer changes
  // eslint-disable-next-line react-hooks/exhaustive-deps -- nextEditSession は ref と setState だけを使う
  useEffect(() => { setEditContent(null); setEditName(null); setEditType(null); setEditError(''); nextEditSession() }, [drawerId])

  // 詳細パネルで今編集している種別と、その使用箇所の数
  const editingType = editType ?? drawerData?.messageType ?? 'text'
  const typeChanged = drawerData !== null && editType !== null && editType !== drawerData.messageType
  const drawerUsageCount = drawerData
    ? drawerData.usedBy.autoReplies.length + drawerData.usedBy.automations.length + scenarioStepUsages.length
    : 0

  const filteredTemplates = templates.filter((t) => {
    if (typeFilter === 'all') return true
    if (typeFilter === 'unused') return t.usageCount === 0
    return t.messageType === typeFilter
  })

  const handleCreate = async () => {
    if (!form.name.trim()) { setFormError('テンプレート名を入力してください'); return }
    if (!form.messageContent.trim()) { setFormError('メッセージ内容を入力してください'); return }
    // タイプと内容が合っているかを確かめる
    const contentError = validateContent(form.messageType, form.messageContent, true)
    if (contentError) { setFormError(contentError); return }
    setSaving(true)
    setFormError('')
    try {
      const res = await api.templates.create(
        form.messageType === 'image' ? { ...form, messageContent: normalizeImageContent(form.messageContent) } : form,
      )
      if (res.success) {
        setShowCreate(false)
        setForm({ name: '', category: 'general', messageType: 'text', messageContent: '' })
        load()
      } else {
        setFormError(res.error)
      }
    } catch {
      setFormError('作成に失敗しました')
    } finally {
      setSaving(false)
    }
  }

  const handleTypeChange = (next: string) => {
    if (!drawerData) return
    setEditError('')
    nextEditSession()
    if (next === drawerData.messageType) {
      // 元の種別に戻したら、中身も保存済みの内容に戻す
      setEditType(null)
      setEditContent(null)
      return
    }
    setEditType(next)
    // 種別が変わると中身の形も変わる (テキスト ↔ JSON) ので、新しい種別の中身は空から入れ直す
    setEditContent('')
  }

  const cancelEdit = () => {
    nextEditSession()
    setEditContent(null)
    setEditName(null)
    setEditType(null)
    setEditError('')
  }

  // 画像アップローダーの結果を下書きに入れる。アップロードを始めたときの編集の区切り
  // (この関数を作った描画のときの editSession) が今と違えば、古い結果なので捨てる。
  const makeImageChangeHandler = (session: number) => (v: ImageUploaderValue | null) => {
    if (session !== editSessionRef.current || savingEditRef.current) return
    setEditError('')
    setEditContent(
      v?.mode === 'line-image'
        ? JSON.stringify({ originalContentUrl: v.originalContentUrl, previewImageUrl: v.previewImageUrl })
        : '',
    )
  }

  const handleSaveEdit = async () => {
    if (!drawerData || savingEdit) return
    const session = editSessionRef.current
    const templateId = drawerData.id
    setEditError('')
    if (editName !== null && !editName.trim()) {
      setEditError('名前を空にはできません')
      return
    }
    const contentEdited = editContent !== null || typeChanged
    if (contentEdited) {
      const contentError = validateContent(
        editingType,
        editContent ?? drawerData.messageContent,
        typeChanged,
        drawerData.usedBy.automations.length > 0,
      )
      if (contentError) {
        setEditError(contentError)
        return
      }
    }
    if (typeChanged && (drawerUsageCount > 0 || usagesFailed)) {
      const label = messageTypeLabels[editingType] ?? editingType
      const where = usagesFailed
        ? '使用箇所の一部を読み込めませんでした。どこかで使われている場合、'
        : `このテンプレートは ${drawerUsageCount} か所で使われています。`
      if (!confirm(`${where}種別を「${label}」に変えると、次に送るメッセージからすぐに反映されます。保存しますか？`)) return
    }
    setSavingEdit(true)
    savingEditRef.current = true
    try {
      const updates: Record<string, string> = {}
      // 中身を変えるときは、種別と中身をいつも 1 回の更新でまとめて送る。別のタブで種別が
      // 変えられていても、種別と中身が食い違った組み合わせを DB に残さないため。
      if (contentEdited) {
        const content = editContent ?? drawerData.messageContent
        updates.messageType = editingType
        updates.messageContent = editingType === 'image' ? normalizeImageContent(content) : content
      }
      if (editName !== null) updates.name = editName
      const res = await api.templates.update(templateId, updates)
      // 保存できたら一覧はいつでも読み直す
      if (res.success) load()
      // 保存中に別のテンプレートを開いた・パネルを閉じたときは、結果をこのパネルに反映しない
      if (session !== editSessionRef.current) return
      if (!res.success) {
        setEditError(res.error ?? '更新に失敗しました')
        return
      }
      // ここで保存は済んでいる。先に PUT の結果 (種別・中身・名前) をパネルに入れてから下書きを消す。
      // こうすると、下書きを消したあとに古い種別の入力欄が出る瞬間が無い。
      const saved = res.data
      setDrawerData((prev) => (prev && prev.id === templateId
        ? { ...prev, name: saved.name, category: saved.category, messageType: saved.messageType, messageContent: saved.messageContent }
        : prev))
      cancelEdit()
      // 更新日などを読み直す。表示の更新だけなので、失敗しても「失敗」とは出さない (再送を防ぐ)。
      // その間に種別の変更・キャンセル・別のテンプレートを開くなどがあれば、古い結果として捨てる。
      const afterSave = editSessionRef.current
      try {
        const r = await api.templates.get(templateId)
        if (r.success && r.data && afterSave === editSessionRef.current) {
          const fresh = r.data
          setDrawerData((prev) => (prev && prev.id === templateId ? fresh : prev))
        }
      } catch { /* 表示の更新だけ失敗。PUT の結果はもう入っている */ }
    } catch {
      if (session === editSessionRef.current) setEditError('更新に失敗しました')
    } finally {
      savingEditRef.current = false
      setSavingEdit(false)
    }
  }

  const handleDelete = async (id: string, usageCount: number) => {
    if (usageCount > 0) {
      if (!confirm(`このテンプレートは ${usageCount} 箇所で使用されています。削除すると参照がクリアされます。続行しますか？`)) return
    } else {
      if (!confirm('このテンプレートを削除しますか？')) return
    }
    try {
      await api.templates.delete(id)
      if (drawerId === id) setDrawerId(null)
      load()
    } catch {
      setError('削除に失敗しました')
    }
  }

  return (
    <div>
      <Header
        title="テンプレート管理"
        action={
          <button
            onClick={() => setShowCreate(true)}
            className="px-4 py-2 text-sm font-medium text-white rounded-lg transition-opacity hover:opacity-90"
            style={{ backgroundColor: '#06C755' }}
          >
            + 新規テンプレート
          </button>
        }
      />

      {error && (
        <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded-lg text-red-700 text-sm">
          {error}
        </div>
      )}

      {/* Type filter */}
      <div className="mb-4 flex flex-wrap gap-2">
        {([
          { key: 'all', label: '全て' },
          { key: 'text', label: 'テキスト' },
          { key: 'flex', label: 'Flex' },
          { key: 'image', label: '画像' },
          { key: 'unused', label: '未使用' },
        ] as const).map(({ key, label }) => (
          <button
            key={key}
            onClick={() => setTypeFilter(key)}
            className={`px-3 py-1.5 text-xs font-medium rounded-full transition-colors ${
              typeFilter === key ? 'text-white' : 'text-gray-600 bg-gray-100 hover:bg-gray-200'
            }`}
            style={typeFilter === key ? { backgroundColor: '#06C755' } : undefined}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Create form */}
      {showCreate && (
        <div className="mb-6 bg-white rounded-lg shadow-sm border border-gray-200 p-6">
          <h2 className="text-sm font-semibold text-gray-800 mb-4">新規テンプレートを作成</h2>
          <div className="space-y-4 max-w-lg">
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">名前 <span className="text-red-500">*</span></label>
              <input
                type="text"
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-500"
                placeholder="例: コスト比較 flex"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">カテゴリ</label>
              <input
                type="text"
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-500"
                placeholder="例: general, 挨拶, 返信"
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">タイプ</label>
              <select
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-500 bg-white"
                value={form.messageType}
                // タイプが変わると内容の形も変わるので、前の内容は消して入れ直してもらう
                onChange={(e) => setForm({ ...form, messageType: e.target.value, messageContent: '' })}
              >
                <option value="text">テキスト</option>
                <option value="flex">Flex</option>
                <option value="image">画像</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">内容 / JSON <span className="text-red-500">*</span></label>
              {form.messageType === 'image' ? (
                <ImageUploader
                  mode="line-image"
                  value={(() => {
                    const img = parseLineImage(form.messageContent)
                    return img ? { mode: 'line-image' as const, ...img } : null
                  })()}
                  onChange={(v) => {
                    // アップロード中にタイプを変えた場合、遅れて届いた画像は入れない
                    setForm((prev) => (prev.messageType !== 'image' ? prev : {
                      ...prev,
                      messageContent: v?.mode === 'line-image'
                        ? JSON.stringify({ originalContentUrl: v.originalContentUrl, previewImageUrl: v.previewImageUrl })
                        : '',
                    }))
                  }}
                  label="テンプレート画像"
                />
              ) : (
                <textarea
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-green-500 resize-y"
                  rows={form.messageType === 'flex' ? 10 : 4}
                  placeholder={form.messageType === 'flex' ? '{"type":"bubble","body":...}' : 'メッセージ内容'}
                  value={form.messageContent}
                  onChange={(e) => setForm({ ...form, messageContent: e.target.value })}
                />
              )}
            </div>

            {formError && <p className="text-xs text-red-600">{formError}</p>}

            <div className="flex gap-2">
              <button
                onClick={handleCreate}
                disabled={saving}
                className="px-4 py-2 text-sm font-medium text-white rounded-lg disabled:opacity-50"
                style={{ backgroundColor: '#06C755' }}
              >
                {saving ? '作成中...' : '作成'}
              </button>
              <button
                onClick={() => { setShowCreate(false); setFormError('') }}
                className="px-4 py-2 text-sm font-medium text-gray-600 bg-gray-100 hover:bg-gray-200 rounded-lg"
              >
                キャンセル
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Table */}
      {loading ? (
        <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="px-4 py-4 border-b border-gray-100 flex items-center gap-4 animate-pulse">
              <div className="h-5 bg-gray-100 rounded w-12" />
              <div className="flex-1 space-y-2">
                <div className="h-3 bg-gray-200 rounded w-48" />
                <div className="h-2 bg-gray-100 rounded w-32" />
              </div>
              <div className="h-3 bg-gray-100 rounded w-12" />
              <div className="h-3 bg-gray-100 rounded w-24" />
            </div>
          ))}
        </div>
      ) : filteredTemplates.length === 0 ? (
        <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-12 text-center">
          <p className="text-gray-500">該当するテンプレートがありません</p>
        </div>
      ) : (
        <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px]">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-200">
                  <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">タイプ</th>
                  <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">名前</th>
                  <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">カテゴリ</th>
                  <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase">使用数</th>
                  <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">更新日</th>
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {filteredTemplates.map((t) => (
                  <tr
                    key={t.id}
                    onClick={() => setDrawerId(t.id)}
                    className={`hover:bg-gray-50 cursor-pointer transition-colors ${drawerId === t.id ? 'bg-green-50' : ''}`}
                  >
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium ${typeBadgeColor[t.messageType] ?? 'bg-gray-100 text-gray-700'}`}>
                        {messageTypeLabels[t.messageType] ?? t.messageType}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <p className="text-sm font-medium text-gray-900">{t.name}</p>
                      <p className="text-[11px] text-gray-400 mt-0.5 truncate max-w-md">
                        {t.messageContent.slice(0, 60)}{t.messageContent.length > 60 ? '...' : ''}
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-blue-50 text-blue-700">
                        {t.category}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <span className={`text-sm ${t.usageCount === 0 ? 'text-gray-400' : 'text-gray-900 font-medium'}`}>
                        {t.usageCount}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-gray-500">{formatDate(t.updatedAt)}</td>
                    <td className="px-4 py-3 text-right">
                      <button
                        onClick={(e) => { e.stopPropagation(); handleDelete(t.id, t.usageCount) }}
                        className="px-2.5 py-1 text-xs font-medium text-red-500 hover:bg-red-50 rounded-md"
                      >
                        削除
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Drawer */}
      {drawerId && (
        <>
          <div
            className="fixed inset-0 bg-black/30 z-30 lg:hidden"
            onClick={() => setDrawerId(null)}
          />
          <div className="fixed inset-y-0 right-0 w-full lg:w-[480px] bg-white shadow-xl border-l border-gray-200 z-40 overflow-y-auto">
            <div className="px-4 py-3 border-b border-gray-200 flex items-center justify-between sticky top-0 bg-white z-10">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                {editName !== null ? (
                  <input
                    type="text"
                    autoFocus
                    value={editName}
                    readOnly={savingEdit}
                    onChange={(e) => setEditName(e.target.value)}
                    className="flex-1 border border-gray-300 rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-green-500"
                  />
                ) : (
                  <h3
                    className="text-sm font-semibold truncate cursor-text"
                    onClick={() => setEditName(drawerData?.name ?? '')}
                    title="クリックで編集"
                  >
                    {drawerData?.name ?? '読み込み中...'}
                  </h3>
                )}
              </div>
              <button
                onClick={() => setDrawerId(null)}
                className="ml-2 text-gray-400 hover:text-gray-600 text-2xl leading-none px-1"
              >
                ×
              </button>
            </div>

            {drawerLoading ? (
              <div className="p-6 text-sm text-gray-400">読み込み中...</div>
            ) : drawerError ? (
              <div className="p-6">
                <p className="text-sm text-red-600 mb-2">読み込みに失敗しました</p>
                <p className="text-xs text-gray-500">{drawerError}</p>
              </div>
            ) : !drawerData ? null : (
              <div className="p-4 space-y-5">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium ${typeBadgeColor[drawerData.messageType] ?? 'bg-gray-100 text-gray-700'}`}>
                    {messageTypeLabels[drawerData.messageType] ?? drawerData.messageType}
                  </span>
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-blue-50 text-blue-700">
                    {drawerData.category}
                  </span>
                  <span className="text-[10px] text-gray-400">
                    更新: {formatDate(drawerData.updatedAt)}
                  </span>
                </div>

                {/* Preview */}
                <div>
                  <h4 className="text-[11px] font-medium text-gray-500 mb-1.5 uppercase tracking-wide">プレビュー</h4>
                  <div className="border border-gray-200 rounded-lg p-3 bg-gray-50 overflow-x-auto">
                    {drawerData.messageType === 'flex' ? (
                      (() => {
                        try {
                          return <FlexPreviewComponent content={drawerData.messageContent} maxWidth={420} />
                        } catch {
                          return <p className="text-xs text-red-500">Flex JSON parse 失敗</p>
                        }
                      })()
                    ) : drawerData.messageType === 'image' ? (
                      (() => {
                        try {
                          const parsed = JSON.parse(drawerData.messageContent)
                          return <img src={parsed.originalContentUrl || parsed.previewImageUrl} alt="" className="max-w-full rounded" />
                        } catch {
                          return <pre className="text-xs whitespace-pre-wrap">{drawerData.messageContent}</pre>
                        }
                      })()
                    ) : (
                      <p className="text-sm whitespace-pre-wrap break-words">{drawerData.messageContent}</p>
                    )}
                  </div>
                </div>

                {/* Edit type */}
                <div>
                  <h4 className="text-[11px] font-medium text-gray-500 mb-1.5 uppercase tracking-wide">種別</h4>
                  <select
                    className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-500 bg-white disabled:opacity-50"
                    value={editingType}
                    onChange={(e) => handleTypeChange(e.target.value)}
                    disabled={savingEdit}
                  >
                    {editableTypes.map((t) => (
                      <option key={t} value={t}>{messageTypeLabels[t] ?? t}</option>
                    ))}
                    {!editableTypes.includes(drawerData.messageType) && (
                      <option value={drawerData.messageType}>
                        {messageTypeLabels[drawerData.messageType] ?? drawerData.messageType}
                      </option>
                    )}
                  </select>
                  {typeChanged && (
                    <p className="mt-1.5 text-[10px] text-amber-700">
                      種別を変えると、中身は新しく入れ直しになります。保存するまでは今の内容のまま届きます。
                      {drawerUsageCount > 0 && ` 保存すると、使用箇所 (${drawerUsageCount} か所) にすぐ反映されます。`}
                    </p>
                  )}
                </div>

                {/* Edit JSON / content */}
                <div>
                  <h4 className="text-[11px] font-medium text-gray-500 mb-1.5 uppercase tracking-wide">
                    {editingType === 'image' ? '画像' : '内容 / JSON 編集'}
                  </h4>
                  {editingType === 'image' ? (
                    // 保存中は画像を変えられないようにする (変えても保存に入らず消えるため)
                    // inert: クリックだけでなく Tab での移動・貼り付けも止める
                    <div className={savingEdit ? 'pointer-events-none opacity-50' : undefined} inert={savingEdit}>
                      <ImageUploader
                        key={`${drawerData.id}:${editSession}`}
                        mode="line-image"
                        value={(() => {
                          const img = parseLineImage(editContent ?? drawerData.messageContent)
                          return img ? { mode: 'line-image' as const, ...img } : null
                        })()}
                        onChange={makeImageChangeHandler(editSession)}
                      />
                    </div>
                  ) : (
                    <textarea
                      rows={editingType === 'flex' ? 12 : 4}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-green-500 resize-y read-only:bg-gray-50"
                      placeholder={editingType === 'flex' ? '{"type":"bubble","body":...}' : 'メッセージ内容'}
                      value={editContent ?? drawerData.messageContent}
                      readOnly={savingEdit}
                      onChange={(e) => { setEditError(''); setEditContent(e.target.value) }}
                    />
                  )}
                </div>

                {(editContent !== null || editName !== null || editType !== null) && (
                  <div className="space-y-2">
                    {editError && <p className="text-xs text-red-600">{editError}</p>}
                    <div className="flex gap-2">
                      <button
                        onClick={handleSaveEdit}
                        disabled={savingEdit}
                        className="px-3 py-1.5 text-xs font-medium text-white rounded-md disabled:opacity-50"
                        style={{ backgroundColor: '#06C755' }}
                      >
                        {savingEdit ? '保存中...' : '保存'}
                      </button>
                      <button
                        onClick={cancelEdit}
                        disabled={savingEdit}
                        className="px-3 py-1.5 text-xs font-medium text-gray-600 bg-gray-100 hover:bg-gray-200 rounded-md disabled:opacity-50"
                      >
                        キャンセル
                      </button>
                    </div>
                  </div>
                )}

                {/* Used by */}
                <div>
                  <h4 className="text-[11px] font-medium text-gray-500 mb-1.5 uppercase tracking-wide">
                    使用箇所 ({drawerData.usedBy.autoReplies.length + drawerData.usedBy.automations.length + scenarioStepUsages.length})
                  </h4>
                  {usagesFailed && (
                    <p className="mb-1.5 text-[11px] text-amber-700">⚠ シナリオでの使用箇所を読み込めませんでした (下の数に入っていない可能性があります)</p>
                  )}
                  {(drawerData.usedBy.autoReplies.length === 0 && drawerData.usedBy.automations.length === 0 && scenarioStepUsages.length === 0) ? (
                    !usagesFailed && <p className="text-[11px] text-gray-400 italic">どこからも使用されていません</p>
                  ) : (
                    <>
                      <ul className="space-y-1.5 text-xs">
                        {drawerData.usedBy.autoReplies.map((ar) => (
                          <li key={`ar-${ar.id}`}>
                            <a href="/auto-replies" className="text-blue-600 hover:underline">
                              🔗 自動返信: {ar.keyword} <span className="text-gray-400">({ar.matchType})</span>
                            </a>
                          </li>
                        ))}
                        {drawerData.usedBy.automations.map((au) => (
                          <li key={`au-${au.id}`}>
                            <a href="/automations" className="text-blue-600 hover:underline">
                              🔗 オートメーション: {au.name} <span className="text-gray-400">({au.eventType})</span>
                            </a>
                          </li>
                        ))}
                        {scenarioStepUsages.map((ss) => (
                          <li key={`ss-${ss.stepId}`}>
                            <a href={`/scenarios/detail?id=${ss.scenarioId}`} className="text-blue-600 hover:underline">
                              🎬 シナリオ: {ss.scenarioName} <span className="text-gray-400">#{ss.stepOrder}</span>
                            </a>
                          </li>
                        ))}
                      </ul>
                      {scenarioStepUsages.length > 0 && (
                        <p className="mt-2 text-[10px] text-amber-700">
                          ⚠ このテンプレートを修正すると、上記すべてに一斉反映されます
                        </p>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        </>
      )}

      <CcPromptButton prompts={ccPrompts} />
    </div>
  )
}
