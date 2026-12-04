import crypto from 'crypto';
import { roomManager } from '../models/Room.js';
import { generateId, sanitizeInput } from '../utils/helpers.js';
import { DEFAULT_SNIPPETS } from '../utils/defaultSnippets.js';

const tokensMatch = (expected, provided) => {
  if (typeof expected !== 'string' || typeof provided !== 'string') return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const readOwnerToken = (req) => {
  const header = req.get('authorization') || '';
  if (header.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  return req.get('x-room-token') || null;
};

// Only opted-in, non-interview rooms are listed: room IDs are effectively
// the access key, so publishing all of them would let anyone walk in.
export const getRooms = (req, res) => {
  try {
    const rooms = roomManager.getListed().map(room => ({
      id: room.id,
      name: room.name,
      language: room.language,
      usersCount: room.users.size,
      isInterviewRoom: room.isInterviewRoom,
      createdAt: room.createdAt
    }));
    res.status(200).json(rooms);
  } catch (error) {
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const createRoom = (req, res) => {
  try {
    const { name, language, isInterview, isInterviewRoom, isPublic } = req.body;
    const isInterviewMode = Boolean(isInterviewRoom ?? isInterview ?? false);
    const safeName = sanitizeInput(name).slice(0, 64) || 'Untitled Room';
    const safeLanguage = Object.hasOwn(DEFAULT_SNIPPETS, language) ? language : 'javascript';
    const roomId = generateId();
    // interviewConfig is not accepted from clients: it is server-controlled state
    const room = roomManager.create(roomId, safeName, safeLanguage, isInterviewMode);
    room.isPublic = isPublic === true && !isInterviewMode;
    room.ownerToken = crypto.randomBytes(24).toString('base64url');

    res.status(201).json({
      id: room.id,
      roomId: room.id,
      name: room.name,
      language: room.language,
      isInterviewRoom: room.isInterviewRoom,
      isPublic: room.isPublic,
      // Shown once, to the creator only: needed to delete the room later
      ownerToken: room.ownerToken
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to create room' });
  }
};

export const getRoom = (req, res) => {
  try {
    const { id } = req.params;
    const room = roomManager.findById(id);
    
    if (!room) {
      return res.status(404).json({ error: 'Room not found' });
    }
    
    res.status(200).json({
      id: room.id,
      name: room.name,
      language: room.language,
      usersCount: room.users.size,
      isInterviewRoom: room.isInterviewRoom,
      createdAt: room.createdAt
    });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const joinRoom = (req, res) => {
  try {
    const { id } = req.params;
    const { username } = req.body;
    
    const room = roomManager.findById(id);
    
    if (!room) {
      return res.status(404).json({ error: 'Room not found' });
    }
    
    res.status(200).json({ message: 'Room exists, proceed to socket connection' });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const deleteRoom = (req, res) => {
  try {
    const { id } = req.params;
    const room = roomManager.findById(id);

    if (!room) {
      return res.status(404).json({ error: 'Room not found' });
    }

    const token = readOwnerToken(req);
    if (!token) {
      return res.status(401).json({ error: 'Room owner token required' });
    }
    if (!tokensMatch(room.ownerToken, token)) {
      return res.status(403).json({ error: 'Not allowed to delete this room' });
    }
    if (room.users.size > 0) {
      return res.status(409).json({ error: 'Room still has connected users' });
    }

    roomManager.delete(id);
    res.status(200).json({ message: 'Room deleted successfully' });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error' });
  }
};
