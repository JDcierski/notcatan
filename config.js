// Optional settings. The defaults work for most home networks, so you can leave this alone.
//
// Hexlands connects players directly (WebRTC). It uses PeerJS's free public matchmaking
// service just to introduce players to each other, and public STUN servers to get through
// home routers. A few networks (some mobile carriers, school or office Wi-Fi) block direct
// connections; for those you can add a TURN relay below. If the free matchmaking service is
// ever down, you can point at your own PeerServer instead.
window.HEXLANDS_CONFIG = {
  // iceServers: [{ urls: 'turn:turn.example.com:3478', username: 'user', credential: 'pass' }],
  // peer: { host: 'my-peerserver.example.com', port: 443, path: '/', secure: true },
};
