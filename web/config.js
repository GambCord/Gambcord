// Public browser configuration. Firebase's web apiKey is an app identifier.
// NEVER paste a service-account JSON, private key, or Cloudflare token here.
// Follow SETUP.md, then replace the empty strings below.
// Voice uses this same API origin; its VOICE_ROOMS binding is configured on the Worker.
// Optional TURN credentials are issued by the Worker. Never put TURN API secrets here.
export default Object.freeze({
  appName: "GambCord",
  firebase: {
    apiKey: "",
    authDomain: "",
    projectId: "",
    appId: "",
    messagingSenderId: ""
  },
  // HTTPS Worker origin only, without /v1 or a trailing slash.
  apiBaseUrl: "",
  pollIntervalMs: 10000,
  idlePollIntervalMs: 30000
});
