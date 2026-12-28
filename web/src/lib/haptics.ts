/** 手势到达触发点时轻振一下。只有 Android 的浏览器支持，其他设备上什么都不做 */
export function haptic() {
  navigator.vibrate?.(10)
}
