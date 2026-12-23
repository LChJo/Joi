/* global icon, primary, teamFaces */
/* exported identity */

'use strict';

// Optical sizes share one silhouette. The small version widens the eyes and omits the cheek mark.
function joiArt(size, mood = 'idle') {
  const tiny = size < 29;
  return `<svg class="joi-art ${mood}" viewBox="0 0 120 110" width="${size}" height="${size}" aria-hidden="true" focusable="false">
   <path fill="#103c34" d="M18 65C18 34 38 18 73 16Q108 17 109 55C113 90 94 105 62 105C29 105 18 89 18 65Z"/>
   <path fill="#d99937" d="M14 63L34 56C24 85 32 94 43 86L38 98H15Z"/>
   <path fill="#f7ca7e" d="M96 94C111 90 119 82 116 65C111 25 90 4 61 4C32 4 15 27 5 56C-4 85 14 105 30 104C49 104 51 84 41 84C42 90 29 99 21 93C13 87 16 70 31 65C65 55 82 42 88 28C89 39 99 51 106 59Q108 80 96 94Z"/>
   <path fill="#103c34" d="M42 16C40 27 42 28 50 30C51 31 50 31 48 31.5C40 33 38 36 34 44C33.5 45 32.6 45 33 43C34.5 34 33 33 25 32C23 31.8 23 30.8 25 30.5C34 28 35 26 41 16Q42 14 42 16Z"/>
   <g class="joi-gaze" fill="#fff9e9">
    ${[0, 1]
      .map(
        (i) => `<g transform="translate(${i ? 89 : 60} ${i ? 64 : 67}) rotate(12)">
       <rect class="open-eye" x="${tiny ? -5.6 : -4.3}" y="-12.5" rx="5.6" width="${tiny ? 11.2 : 8.6}" height="25"/>
       <path class="smile-eye" fill="none" stroke="#fff9e9" stroke-width="5" stroke-linecap="round" d="M-6 2Q0 -8 6 2"/>
       <rect class="rest-eye" x="-7" y="-2" rx="2" width="14" height="4"/>
    </g>`,
      )
      .join('')}
   </g>${tiny ? '' : '<circle cx="98" cy="72" r="1.6" fill="#ffca76"/>'}
  </svg>`;
}
const signature = '<img class="signature" src="wordmark.svg" width="55" height="35" alt="Joi">';
function identity() {
  return `<section class="identity-intro">
    <div class="art-print"><img src="joi-master.png" alt="Joi 的金色短发与森林绿面庞原画"></div>
    <div>${signature}<h2>回眸的 Joi</h2>
    <p>把香槟色短发收成一笔弯钩。朝向对话的两只眼睛，和群里的伙伴说同一种视觉语言。</p>
    <div class="brand-history">${joiArt(60)}${icon('ChatsCircle')}${teamFaces(['lime', 'tangerine', 'note'], 32)}</div>
    ${primary('go:install', '从安装开始体验 ' + icon('ArrowRight'))}</div></section>
    <h2>在不同尺寸下看她</h2>
    <div class="size-study">${['paper', 'ink'].map((bg) => `<div class="size-row ${bg}">${[18, 34, 60, 120].map((n) => `<div>${joiArt(n)}<small>${n} px</small></div>`).join('')}</div>`).join('')}</div>
    <h2>回应你的动作</h2>
    <div class="poses">${[
      ['idle', '倾听'],
      ['private', '输入密码'],
      ['thinking', '正在连接'],
      ['ready', '准备好了'],
    ]
      .map(([mood, label]) => `<div>${joiArt(78, mood)}<small>${label}</small></div>`)
      .join('')}</div>`;
}
