// Public browser configuration. Firebase's web apiKey is an app identifier.
// NEVER paste a service-account JSON, private key, or Cloudflare token here.
// Follow SETUP.md, then replace the empty strings below.
// Voice uses this same API origin; its VOICE_ROOMS binding is configured on the Worker.
// Optional TURN credentials are issued by the Worker. Never put TURN API secrets here.
export default Object.freeze({
  appName: "GambCord",
  firebase: {
    apiKey: "AIzaSyA7Tx2hk0ETfOjYn0WvTEM5zWxZ0FcSiA8",
    authDomain: "gambcord.firebaseapp.com",
    projectId: "gambcord",
    appId: "1:418982456191:web:795c3cb480be918704084a",
    messagingSenderId: "418982456191"
  },
  // HTTPS Worker origin only, without /v1 or a trailing slash.
  apiBaseUrl: "https://gambcord-api.nearby-voice.workers.dev/",
  pollIntervalMs: 10000,
  idlePollIntervalMs: 30000
});
