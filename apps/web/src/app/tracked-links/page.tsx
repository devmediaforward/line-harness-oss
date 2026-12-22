'use client'

import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { api } from '@/lib/api'
import type { TrackedLinkItem } from '@/lib/api'
import Header from '@/components/layout/header'
import { useAccount } from '@/contexts/account-context'

/** 配信時に自動で作られたリンクの名前の頭。 */
const AUTO_NAME_PREFIX = 'auto: '

const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString('ja-JP', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })

const inputClass =
  'w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#06C755]'

export default function TrackedLinksPage() {
  const { selectedAccountId } = useAccount()
  const [links, setLinks] = useState<TrackedLinkItem[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [showAuto, setShowAuto] = useState(false)

  const [name, setName] = useState('')
  const [originalUrl, setOriginalUrl] = useState('')
  const [ogTitle, setOgTitle] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState('')
  const [created, setCreated] = useState<TrackedLinkItem | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try {
      const res = await api.trackedLinks.list()
      if (!res.success) throw new Error()
      setLinks(res.data)
    } catch {
      setLoadError('一覧を読み込めませんでした。「更新」を押してもう一度お試しください。')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (submitting) return
    setFormError('')

    const trimmedName = name.trim()
    if (!trimmedName) {
      setFormError('管理用の名前を入力してください。')
      return
    }
    let url: URL | null = null
    try {
      url = new URL(originalUrl.trim())
    } catch {
      url = null
    }
    if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
      setFormError('飛び先の URL は「https://」か「http://」で始まる正しい URL を入力してください。')
      return
    }

    setSubmitting(true)
    try {
      const res = await api.trackedLinks.create({
        name: trimmedName,
        originalUrl: url.href,
        ogTitle: ogTitle.trim() || undefined,
        lineAccountId: selectedAccountId ?? undefined,
      })
      if (!res.success) throw new Error()
      setCreated(res.data)
      setLinks((prev) => [res.data, ...prev.filter((l) => l.id !== res.data.id)])
      setName('')
      setOriginalUrl('')
      setOgTitle('')
    } catch {
      setFormError('発行できませんでした。時間をおいてもう一度お試しください。')
    } finally {
      setSubmitting(false)
    }
  }

  const onCopy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      setTimeout(() => setCopiedKey((current) => (current === key ? null : current)), 1200)
    } catch {
      // コピーできないときは表示している URL を手で選んでもらう
    }
  }

  const visibleLinks = showAuto ? links : links.filter((l) => !l.name.startsWith(AUTO_NAME_PREFIX))

  return (
    <div>
      <Header
        title="計測リンク"
        description="配信の本文や画像のリンク先に貼ると、押された回数を数えられます。同じ人が 2 回押すと 2 回と数えます。"
      />

      <form onSubmit={onSubmit} noValidate className="bg-white rounded-xl border border-gray-200 p-5 mb-6 space-y-4">
        <div>
          <label htmlFor="link-name" className="block text-sm font-medium text-gray-700 mb-1">
            管理用の名前 <span className="text-red-500">（必須）</span>
          </label>
          <input
            id="link-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例: 年末のお知らせ・本文のリンク"
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="link-url" className="block text-sm font-medium text-gray-700 mb-1">
            飛び先の URL <span className="text-red-500">（必須）</span>
          </label>
          <input
            id="link-url"
            type="url"
            value={originalUrl}
            onChange={(e) => setOriginalUrl(e.target.value)}
            placeholder="https://"
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="link-og-title" className="block text-sm font-medium text-gray-700 mb-1">
            お客様に見える見出し（任意）
          </label>
          <input
            id="link-og-title"
            value={ogTitle}
            onChange={(e) => setOgTitle(e.target.value)}
            placeholder="例: ご予約はこちら"
            className={inputClass}
          />
          <p className="mt-1 text-xs text-gray-500">
            LINE で送ると、リンクの下に表示されます。空のままだと、管理用の名前がお客様に見えます。
          </p>
        </div>

        {formError && (
          <div role="alert" className="p-3 rounded bg-red-50 border border-red-200 text-red-700 text-sm">
            {formError}
          </div>
        )}

        <button
          type="submit"
          disabled={submitting || loading}
          className="px-4 py-2 rounded-lg text-white text-sm font-medium disabled:opacity-50"
          style={{ backgroundColor: '#06C755' }}
        >
          {submitting ? '発行しています...' : 'リンクを発行'}
        </button>
      </form>

      {created && (
        <div className="rounded-xl border-2 border-[#06C755] bg-green-50 p-5 mb-6">
          <p className="text-sm font-semibold text-gray-900 mb-2">
            「{created.name}」の計測用の URL を発行しました
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-base font-mono text-gray-900 break-all">{created.trackingUrl}</span>
            <button
              type="button"
              onClick={() => onCopy(created.trackingUrl, 'created')}
              className="px-3 py-1.5 rounded-lg text-white text-sm font-medium"
              style={{ backgroundColor: '#06C755' }}
            >
              {copiedKey === 'created' ? 'コピーしました' : 'コピー'}
            </button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap justify-between items-center gap-3 mb-4">
        <label className="flex items-center gap-2 text-sm text-gray-600">
          <input type="checkbox" checked={showAuto} onChange={(e) => setShowAuto(e.target.checked)} />
          配信のときに自動で作られたリンクも表示する
        </label>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading || submitting}
          className="px-3 py-1.5 rounded-lg border border-gray-300 bg-white text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          更新
        </button>
      </div>

      {loadError && (
        <div role="alert" className="p-3 rounded bg-red-50 border border-red-200 text-red-700 text-sm mb-4">
          {loadError}
        </div>
      )}

      {loading ? (
        <div className="bg-white rounded-lg border border-gray-200 p-8 text-center text-gray-400">
          読み込み中...
        </div>
      ) : visibleLinks.length === 0 ? (
        !loadError && (
          <div className="bg-white rounded-lg border border-gray-200 p-8 text-center text-gray-400">
            まだ計測リンクはありません。上の欄から発行してください。
          </div>
        )
      ) : (
        <div className="bg-white rounded-lg border border-gray-200 overflow-x-auto">
          <table className="w-full min-w-[900px]">
            <thead className="bg-gray-50 border-b border-gray-200">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500">名前</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500">飛び先の URL</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500">計測用の URL</th>
                <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 whitespace-nowrap">タップ数</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500">作成日</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200">
              {visibleLinks.map((link) => (
                <tr key={link.id}>
                  <td className="px-4 py-3 text-sm font-medium text-gray-900">
                    {link.name}
                    {link.ogTitle && (
                      <span className="block text-xs font-normal text-gray-500">見出し: {link.ogTitle}</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-sm text-gray-600">
                    <span className="block max-w-[240px] truncate" title={link.originalUrl}>
                      {link.originalUrl}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-sm">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-gray-700 break-all">{link.trackingUrl}</span>
                      <button
                        type="button"
                        onClick={() => onCopy(link.trackingUrl, link.id)}
                        className="shrink-0 text-xs font-medium text-[#06C755] hover:underline"
                      >
                        {copiedKey === link.id ? 'コピーしました' : 'コピー'}
                      </button>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right text-2xl font-bold text-gray-900 tabular-nums">
                    {link.clickCount}
                  </td>
                  <td className="px-4 py-3 text-sm text-gray-500 whitespace-nowrap">
                    {formatDate(link.createdAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
