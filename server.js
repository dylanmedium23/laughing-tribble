const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const { WebcastPushConnection } = require('tiktok-live-connector');

const app = express();
app.use(cors());

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

let tiktokConnection = null;

app.get('/', (req, res) => {
  res.send('Serveur TikTok Live actif.');
});

io.on('connection', (socket) => {
  console.log('Interface connectée :', socket.id);

  socket.on('connect_tiktok', (username) => {
    const cleanUser = String(username || '').replace('@', '').trim();
    if (!cleanUser) return;

    if (tiktokConnection) {
      try {
        tiktokConnection.disconnect();
      } catch (e) {
        console.error('Erreur déconnexion précédente:', e);
      }
      tiktokConnection = null;
    }

    const options = {};
    if (process.env.SIGN_API_KEY) {
      options.signApiKey = process.env.SIGN_API_KEY.trim();
    }

    tiktokConnection = new WebcastPushConnection(cleanUser, options);

    tiktokConnection.connect()
      .then((state) => {
        console.log(`Connecté au live de @${cleanUser} (Room ID: ${state.roomId})`);
        io.emit('tiktok_status', { connected: true, user: cleanUser });

        tiktokConnection.getAvailableGifts()
          .then((giftList) => {
            if (!Array.isArray(giftList)) return;
            const formattedGifts = giftList
              .map((g) => ({
                id: g.id,
                name: g.name,
                diamondCount: g.diamond_count || 0,
                iconUrl: g.image?.url_list?.[0] || ''
              }))
              .sort((a, b) => a.diamondCount - b.diamondCount);

            io.emit('tiktok_gift_list', formattedGifts);
            console.log(`${formattedGifts.length} cadeaux envoyés à l'interface.`);
          })
          .catch((err) => console.error('Erreur liste cadeaux:', err));
      })
      .catch((err) => {
        console.error('Erreur connexion TikTok:', err);
        io.emit('tiktok_status', { connected: false, error: err.message });
      });

    tiktokConnection.on('chat', (data) => {
      io.emit('tiktok_chat', {
        uniqueId: data.uniqueId,
        nickname: data.nickname,
        comment: data.comment,
        followRole: data.followRole || 0,
        isFollower: (data.followRole || 0) > 0,
        profilePictureUrl: data.profilePictureUrl,
        timestamp: Date.now()
      });
    });

    tiktokConnection.on('gift', (data) => {
      if (data.giftType === 1 && !data.repeatEnd) return;

      io.emit('tiktok_gift', {
        uniqueId: data.uniqueId,
        nickname: data.nickname,
        giftId: data.giftId,
        giftName: data.giftName,
        diamondCount: data.diamondCount || 0,
        repeatCount: data.repeatCount || 1,
        totalCoins: (data.diamondCount || 0) * (data.repeatCount || 1),
        followRole: data.followRole || 0,
        isFollower: (data.followRole || 0) > 0,
        timestamp: Date.now()
      });
    });

    tiktokConnection.on('streamEnd', () => {
      io.emit('tiktok_status', { connected: false, error: 'Le live est terminé.' });
    });
  });

  socket.on('disconnect_tiktok', () => {
    if (tiktokConnection) {
      try {
        tiktokConnection.disconnect();
      } catch (e) {
        console.error('Erreur déconnexion:', e);
      }
      tiktokConnection = null;
      io.emit('tiktok_status', { connected: false });
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Serveur démarré sur le port ${PORT}`);
});
