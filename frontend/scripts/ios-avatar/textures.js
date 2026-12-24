// 替换素材库里加载图片和着色的两个文件：手机上由原生加载，这里只说要哪张图、着什么色。

export const loadImage = () => Promise.resolve({})
export const tinted = (file, ink, part) => Promise.resolve(`${file} ${ink} ${part}`)
