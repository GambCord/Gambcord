/*
 * Curated Tenor GIF starter gallery, checked against public sharing pages on
 * 2026-12-01. Each pageUrl is the source for its URL, title and dimensions;
 * every media URL below was observed via that page's public image link.
 * Tenor's page-reported file sizes were below 1 MiB (21–744 KB) when checked.
 * These are externally hosted links, not a live Tenor search/API integration.
 *
 * Tenor's API shut down on 2026-06-30. No API key or private endpoint is used.
 * https://support.google.com/tenor/answer/10455265?hl=en
 * Public sharing remains subject to https://tenor.com/legal-terms.
 * Example of Tenor's public search route:
 * https://tenor.com/search/minecraft-gifs
 */

export const TENOR_GIFS = Object.freeze([
  {
    id: '4528047934663998106',
    title: 'Good game',
    url: 'https://media.tenor.com/Ptbbmx-WupoAAAAj/gg-good-game.gif',
    pageUrl: 'https://tenor.com/view/gg-good-game-gaming-gamer-win-gif-4528047934663998106',
    width: 498,
    height: 498,
    category: 'gaming',
    tags: ['gg', 'good game', 'gaming', 'gamer', 'win', 'well played'],
  },
  {
    id: '15641313009155877659',
    title: 'Minecraft thumbs-up',
    url: 'https://media.tenor.com/2REbT4NuqxsAAAAj/minecraft-gamer-youtube.gif',
    pageUrl: 'https://tenor.com/view/minecraft-gamer-youtube-minecraft-server-gif-15641313009155877659',
    width: 498,
    height: 498,
    category: 'gaming',
    tags: ['minecraft', 'gamer', 'thumbs up', 'nice', 'good', 'yes'],
  },
  {
    id: '10905358153891328961',
    title: 'Good game crown',
    url: 'https://media.tenor.com/l1eddj8aM8EAAAAj/gaming-gamer.gif',
    pageUrl: 'https://tenor.com/view/gaming-gamer-livestream-streamer-live-gif-10905358153891328961',
    width: 480,
    height: 480,
    category: 'gaming',
    tags: ['gg', 'good game', 'gaming', 'gamer', 'well played', 'crown', 'victory'],
  },
  {
    id: '14581402',
    title: 'Hello wave',
    url: 'https://media.tenor.com/WK6wYXKMS4EAAAAj/hello-wave.gif',
    pageUrl: 'https://tenor.com/view/hello-wave-hi-cat-cute-gif-14581402',
    width: 350,
    height: 498,
    category: 'reactions',
    tags: ['hello', 'hi', 'wave', 'cat', 'cute', 'happy'],
  },
  {
    id: '16071559096854809369',
    title: 'Be right back',
    url: 'https://media.tenor.com/3wml2Qq6ixkAAAAj/brb.gif',
    pageUrl: 'https://tenor.com/view/brb-gif-16071559096854809369',
    width: 498,
    height: 335,
    category: 'gaming',
    tags: ['brb', 'be right back', 'afk', 'back soon', 'wait'],
  },
  {
    id: '11096557895522741847',
    title: 'LOL cat',
    url: 'https://media.tenor.com/mf7knSgwblcAAAAj/lol-funny.gif',
    pageUrl: 'https://tenor.com/view/lol-funny-gif-11096557895522741847',
    width: 498,
    height: 498,
    category: 'reactions',
    tags: ['lol', 'laugh', 'funny', 'cat', 'haha'],
  },
  {
    id: '17292819046735703252',
    title: 'Thank you',
    url: 'https://media.tenor.com/7_xvTT3KbNQAAAAj/thank-you-thanks.gif',
    pageUrl: 'https://tenor.com/view/thank-you-thanks-thankyou-appreciation-gratitude-gif-17292819046735703252',
    width: 498,
    height: 498,
    category: 'reactions',
    tags: ['thanks', 'thank you', 'ty', 'appreciation', 'gratitude'],
  },
  {
    id: '4194986246818317124',
    title: 'Thinking',
    url: 'https://media.tenor.com/OjeVw_dBQ0QAAAAj/thinking.gif',
    pageUrl: 'https://tenor.com/view/thinking-gif-4194986246818317124',
    width: 498,
    height: 498,
    category: 'reactions',
    tags: ['thinking', 'hmm', 'wait', 'computer'],
  },
  {
    id: '3337709218587327219',
    title: 'Confetti celebration',
    url: 'https://media.tenor.com/LlHs2bFxuvMAAAAj/confetti-party.gif',
    pageUrl: 'https://tenor.com/view/confetti-party-congrats-congratulations-celebration-gif-3337709218587327219',
    width: 270,
    height: 480,
    category: 'celebrate',
    tags: ['confetti', 'party', 'congrats', 'celebrate', 'win', 'yay'],
  },
  {
    id: '13610316',
    title: 'Party popper',
    url: 'https://media.tenor.com/qg8K8VOmzJwAAAAj/party-popper-confetti.gif',
    pageUrl: 'https://tenor.com/view/party-popper-confetti-celebrate-party-cheer-gif-13610316',
    width: 362,
    height: 300,
    category: 'celebrate',
    tags: ['party', 'confetti', 'celebrate', 'cheer', 'rabbit', 'yay'],
  },
  {
    id: '4985335769279758495',
    title: 'LOL',
    url: 'https://media.tenor.com/RS94d_34AJ8AAAAj/lol.gif',
    pageUrl: 'https://tenor.com/view/lol-gif-4985335769279758495',
    width: 480,
    height: 464,
    category: 'reactions',
    tags: ['lol', 'laugh', 'funny', 'haha'],
  },
  {
    id: '15721338704542195492',
    title: 'Grumpy bear thinking',
    url: 'https://media.tenor.com/2i1qQa3WXyQAAAAj/think-thinking.gif',
    pageUrl: 'https://tenor.com/view/think-thinking-no-grumpy-bear-grumpy-gif-15721338704542195492',
    width: 180,
    height: 180,
    category: 'reactions',
    tags: ['think', 'thinking', 'grumpy', 'bear', 'care bear', 'cute'],
  },
].map(gif => Object.freeze({ ...gif, tags: Object.freeze(gif.tags) })));
