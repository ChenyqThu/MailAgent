// 同一个对象上的写入按发起顺序一个一个发。连着拨几下开关时，后发的请求可能先到，最后存下来的
// 就不是用户最后一次的选择。

const tails = new Map<string, Promise<unknown>>()

/** 前面没有同 key 的写入时立即（同步）发起，否则等前一个结束，不管它成没成功。 */
export function inOrder<T>(key: string, write: () => Promise<T>): Promise<T> {
  const previous = tails.get(key)
  const current = previous ? previous.then(write, write) : write()
  tails.set(key, current)
  const release = (): void => {
    if (tails.get(key) === current) tails.delete(key)
  }
  current.then(release, release)
  return current
}
