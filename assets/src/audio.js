// audio.js —— 叫声反馈占位。
//
// 合成汪声早已删除（用户实测不对），“汪！”字和对话框也按用户要求去掉：
// playBark 现在什么都不做，只保留函数名和签名，让碰脸、展示动画等所有
// 调用点不用改。后期接入真实叫声音频时，只改这一个文件：
// 在 playBark(count) 里播放 count 声即可（注意移动端需在用户手势后
// resume AudioContext，或直接用 <audio> 元素播放）。
export function playBark(count) { /* 无声占位：等真实叫声音频接入 */}
