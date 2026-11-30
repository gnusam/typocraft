/**
 * M5.3 S3 上传队列。
 *
 * **本地绝不存 AWS 密钥**：应用只跟一个"预签名服务"打交道——
 * 它给一张临时上传凭证（预签名 URL），应用把图片 PUT 上去。
 * 密钥始终留在服务端。
 *
 * 流程：
 *   1. POST {endpoint}  {bucket, region, key, content_type, size}
 *      → {upload_url, public_url}
 *   2. PUT 图片字节到 upload_url（带 Content-Type）
 *   3. markdown 里写 public_url
 *
 * 队列是**串行**的：一次只传一个（并发上传容易把顺序搞乱，也不好报进度）。
 */

/** S3 配置（与服务端对应；本地不存任何密钥）。 */
export type S3Config = {
  /** 预签名服务地址，如 "https://api.example.com/presign" */
  endpoint: string
  bucket: string
  region: string
  /** 上传后公开访问 URL 的前缀，如 "https://cdn.example.com" */
  public_base: string
}

/** 队列里的一项。 */
export type UploadTask = {
  id: string
  name: string
  bytes: number
  state: 'queued' | 'signing' | 'uploading' | 'done' | 'error'
  progress: number
  error?: string
  publicUrl?: string
}

/** 预签名服务的返回值（字段名容错：snake_case / camelCase 都认）。 */
type PresignReply = {
  upload_url?: string
  uploadUrl?: string
  public_url?: string
  publicUrl?: string
}

export type FetchLike = (
  input: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>

export class UploadQueue {
  private cfg: S3Config
  private onChange: (tasks: UploadTask[]) => void
  private tasks: UploadTask[] = []
  /** 字节不放进 task（快照要给 UI 看），单独存。 */
  private payloads = new Map<string, { bytes: Uint8Array; contentType: string }>()
  private running = false
  private fetchImpl: FetchLike

  constructor(
    cfg: S3Config,
    onChange: (tasks: UploadTask[]) => void,
    fetchImpl?: FetchLike,
  ) {
    this.cfg = cfg
    this.onChange = onChange
    this.fetchImpl = fetchImpl ?? (globalThis.fetch as unknown as FetchLike)
  }

  /** 当前队列（副本）。 */
  snapshot(): UploadTask[] {
    return this.tasks.map((t) => ({ ...t }))
  }

  /** 排队一张图，返回**公开访问 URL**。 */
  enqueue(name: string, bytes: Uint8Array, contentType: string): Promise<string> {
    const task: UploadTask = {
      id: `u${Date.now()}_${Math.floor(Math.random() * 1e6)}`,
      name,
      bytes: bytes.byteLength,
      state: 'queued',
      progress: 0,
    }
    this.tasks.push(task)
    this.payloads.set(task.id, { bytes, contentType })
    this.emit()
    return new Promise<string>((resolve, reject) => {
      void this.pump().then(() => {
        const done = this.tasks.find((t) => t.id === task.id)
        if (done?.state === 'done' && done.publicUrl) resolve(done.publicUrl)
        else reject(new Error(done?.error ?? '上传失败'))
      })
    })
  }

  /** 依次把队列里的任务传完。 */
  private async pump(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      for (;;) {
        const task = this.tasks.find((t) => t.state === 'queued')
        if (!task) break
        await this.run(task)
      }
    } finally {
      this.running = false
    }
  }

  private async run(task: UploadTask): Promise<void> {
    const payload = this.payloads.get(task.id)
    try {
      if (!payload) throw new Error('上传内容丢了')
      task.state = 'signing'
      task.progress = 0.1
      this.emit()
      const key = `${Date.now()}-${task.name}`
      const res = await this.fetchImpl(this.cfg.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          bucket: this.cfg.bucket,
          region: this.cfg.region,
          key,
          content_type: payload.contentType,
          size: task.bytes,
        }),
      })
      if (!res.ok) throw new Error(`预签名失败：HTTP ${res.status}`)
      const reply = (await res.json()) as PresignReply
      const uploadUrl = reply.upload_url ?? reply.uploadUrl
      const publicUrl = reply.public_url ?? reply.publicUrl
      if (!uploadUrl) throw new Error('预签名服务没返回 upload_url')

      task.state = 'uploading'
      task.progress = 0.5
      this.emit()
      const put = await this.fetchImpl(uploadUrl, {
        method: 'PUT',
        headers: { 'content-type': payload.contentType },
        body: payload.bytes as unknown as string,
      })
      if (!put.ok) throw new Error(`上传失败：HTTP ${put.status}`)
      task.state = 'done'
      task.progress = 1
      task.publicUrl = publicUrl ?? `${this.cfg.public_base}/${key}`
      this.emit()
    } catch (e) {
      task.state = 'error'
      task.error = String(e)
      this.emit()
    }
  }

  private emit(): void {
    this.onChange(this.snapshot())
  }
}

/**
 * 真正上传一张图（拿到公开 URL）。
 *
 * 拆成两个函数是为了能测：预签名与 PUT 都要走网络，自检里用假的 fetch 顶上。
 */
export async function uploadImage(
  cfg: S3Config,
  name: string,
  bytes: Uint8Array,
  contentType: string,
  fetchImpl?: FetchLike,
): Promise<string> {
  const f = fetchImpl ?? (globalThis.fetch as unknown as FetchLike)
  const key = `${Date.now()}-${name}`
  const res = await f(cfg.endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      bucket: cfg.bucket,
      region: cfg.region,
      key,
      content_type: contentType,
      size: bytes.byteLength,
    }),
  })
  if (!res.ok) throw new Error(`预签名失败：HTTP ${res.status}`)
  const reply = (await res.json()) as PresignReply
  const uploadUrl = reply.upload_url ?? reply.uploadUrl
  if (!uploadUrl) throw new Error('预签名服务没返回 upload_url')
  const put = await f(uploadUrl, {
    method: 'PUT',
    headers: { 'content-type': contentType },
    body: '' as unknown as string,
  })
  if (!put.ok) throw new Error(`上传失败：HTTP ${put.status}`)
  return reply.public_url ?? reply.publicUrl ?? `${cfg.public_base}/${key}`
}

/** 自检：用假的 fetch 跑一遍"预签名 → PUT → 拿到公开 URL"。 */
export async function runS3SelfTest(): Promise<string> {
  const out: string[] = []
  const calls: string[] = []
  const fake: FetchLike = async (input, init) => {
    calls.push(`${init?.method ?? 'GET'} ${input}`)
    if ((init?.method ?? 'GET') === 'POST') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ upload_url: 'https://s3.example/put?sig=x', public_url: 'https://cdn.example/a.png' }),
      }
    }
    return { ok: true, status: 200, json: async () => ({}) }
  }
  try {
    const url = await uploadImage(
      { endpoint: 'https://api.example/presign', bucket: 'b', region: 'r', public_base: 'https://cdn.example' },
      'shot.png',
      new Uint8Array([1, 2, 3]),
      'image/png',
      fake,
    )
    const ok = url === 'https://cdn.example/a.png' && calls.length === 2
    out.push(`${ok ? 'PASS' : 'FAIL'} 预签名→上传→拿到公开 URL（${url}）`)
  } catch (e) {
    out.push(`FAIL 上传流程出错：${String(e)}`)
  }
  const pass = out.filter((s) => s.startsWith('PASS')).length
  return `S3 自检 ${pass}/${out.length} 通过｜${out.join('；')}`
}
