import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import { TikTokLiveConnection, RoomIdRouteConfig } from 'tiktok-live-connector';

// Désactive le fallback payant EulerStream pour le Room ID
RoomIdRouteConfig.skipFetchRoomIdFromEulerRoute = true;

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

  socket.on('connect_tiktok', (payload) => {
    const rawUser = typeof payload === 'object' ? payload?.username : payload;
    const rawRoomId = typeof payload === 'object' ? payload?.roomId : '';
    const cleanUser = String(rawUser || '').replace('@', '').trim();
    const cleanRoomId = String(rawRoomId || '').trim();

    if (!cleanUser && !cleanRoomId) return;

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

    tiktokConnection = new TikTokLiveConnection(cleanUser || 'tiktok', options);

    const connectPromise = cleanRoomId
      ? tiktokConnection.connect(cleanRoomId)
      : tiktokConnection.connect();

    connectPromise
      .then((state) => {
        console.log(`Connecté au live de @${cleanUser || 'live'} (Room ID: ${state.roomId})`);
        io.emit('tiktok_status', { connected: true, user: cleanUser || state.roomId });

        tiktokConnection.fetchAvailableGifts()
          .then((giftList) => {
            if (!Array.isArray(giftList)) return;
            const formattedGifts = giftList
              .map((g) => ({
                id: g.id,
                name: g.name,
                diamondCount: g.diamond_count ?? g.diamondCount ?? 0,
                iconUrl: g.image?.url_list?.[0] || g.icon?.url_list?.[0] || ''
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

    // Helper pour extraire proprement l'utilisateur (compatible v1 & v2)
    function extractUser(data) {
      const user = data.user || data.common?.user || data;
      const followRole = user.followInfo?.followStatus ?? data.followRole ?? 0;
      const uniqueId =
        user.uniqueId ||
        user.displayId ||
        data.uniqueId ||
        user.idStr ||
        user.userId ||
        user.id ||
        'inconnu';
      const nickname =
        user.nickname ||
        data.nickname ||
        user.displayId ||
        user.uniqueId ||
        'Inconnu';

      return {
        uniqueId: String(uniqueId),
        nickname: String(nickname),
        followRole,
        isFollower: followRole > 0,
        profilePictureUrl: user.profilePictureUrl || data.profilePictureUrl || ''
      };
    }

    // Commentaires
    tiktokConnection.on('chat', (data) => {
      const u = extractUser(data);
      const commentText =
        data.comment ||
        data.content ||
        data.text ||
        data.msg ||
        '';

      io.emit('tiktok_chat', {
        ...u,
        comment: commentText,
        timestamp: Date.now()
      });
    });

    // Cadeaux
    tiktokConnection.on('gift', (data) => {
      if (data.giftType === 1 && !data.repeatEnd) return;

      const u = extractUser(data);
      const gift = data.giftDetails || data.extendedGiftInfo || data.gift || {};

      const giftName =
        gift.giftName ||
        gift.name ||
        data.giftName ||
        gift.describe ||
        'Cadeau';

      const diamondCount = Number(
        gift.diamondCount ??
        gift.diamond_count ??
        data.diamondCount ??
        data.diamond_count ??
        0
      );

      const repeatCount = Number(data.repeatCount || data.comboCount || 1);

      io.emit('tiktok_gift', {
        ...u,
        giftId: data.giftId ?? gift.id ?? giftName,
        giftName,
        diamondCount,
        repeatCount,
        totalCoins: diamondCount * repeatCount,
        timestamp: Date.now()
      });
    });

    // Nouveaux abonnés (Follows)
    tiktokConnection.on('follow', (data) => {
      const u = extractUser(data);
      io.emit('tiktok_follow', {
        ...u,
        timestamp: Date.now()
      });
    });

    // Tapotages (Likes)
    tiktokConnection.on('like', (data) => {
      const u = extractUser(data);
      const likeCount = Number(data.likeCount ?? data.count ?? 1);
      io.emit('tiktok_like', {
        ...u,
        likeCount,
        totalLikeCount: Number(data.totalLikeCount ?? 0),
        timestamp: Date.now()
      });
    });

    // Fin du live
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
