// 本机属于当前账号的数据：本地库（OPFS 里的 sqlite 池）、待发文件、密钥包装库
import { wipeBlobs } from './blobs'
import { wipeWrapKey } from './secret/wrap'

/** sqlite OPFS SAH 池所在的目录 */
export const POOL_DIRECTORY = '/web-chat'

/**
 * 不经过同步 Worker 删除本机数据，用于上次退出登录时 Worker 没删完的情况（启动时 Worker 还没开始运行）。
 * 池文件仍被其他标签页的 Worker 占着时抛出
 */
export async function wipeLocalData() {
  const root = await navigator.storage.getDirectory()
  try {
    await root.removeEntry(POOL_DIRECTORY.slice(1), { recursive: true })
  } catch (e) {
    if (!(e instanceof DOMException && e.name === 'NotFoundError')) throw e
  }
  await wipeBlobs()
  await wipeWrapKey()
}
