const Chat = require('../models/Chat');
const Message = require('../models/Message');
const User = require('../models/User');

// Store online users
const onlineUsers = new Map(); // userId -> socketId

/**
 * Handle socket connection
 */
const handleConnection = (io, socket) => {
  const userId = socket.userId;
  const userRole = socket.userRole;

  console.log(`User connected: ${userId} (${userRole})`);

  // Add user to online users
  onlineUsers.set(userId, socket.id);

  // Join user's personal room
  socket.join(`user:${userId}`);

  // If user is admin, also join admin room for overview notifications
  if (userRole === 'admin') {
    socket.join(`admin:${userId}`);
    console.log(`Admin ${userId} joined admin room for overview notifications`);
  }

  // Emit online status to relevant users
  emitOnlineStatus(io, userId, userRole, true);

  // Handle disconnect
  socket.on('disconnect', () => {
    console.log(`User disconnected: ${userId}`);
    onlineUsers.delete(userId);
    emitOnlineStatus(io, userId, userRole, false);
  });

  // Handle join chat room
  socket.on('join_chat', async (chatId) => {
    try {
      // Verify user is a participant in this chat
      const chat = await Chat.findById(chatId);
      if (!chat) {
        return socket.emit('error', { message: 'Chat not found' });
      }

      if (!chat.participants.some(p => p.toString() === userId)) {
        return socket.emit('error', { message: 'Not authorized to access this chat' });
      }

      // Join chat room
      socket.join(`chat:${chatId}`);
      console.log(`User ${userId} joined chat ${chatId}`);

      // Mark messages as read
      await Message.updateMany(
        {
          chat: chatId,
          sender: { $ne: userId },
          'readBy.user': { $ne: userId },
        },
        {
          $push: {
            readBy: {
              user: userId,
              readAt: new Date(),
            },
          },
          $set: { status: 'read' },
        }
      );

      // Update unread count
      await Chat.findByIdAndUpdate(chatId, {
        $set: { [`unreadCount.${userId}`]: 0 },
      });

      socket.emit('joined_chat', { chatId });
    } catch (error) {
      console.error('Error joining chat:', error);
      socket.emit('error', { message: 'Failed to join chat' });
    }
  });

  // Handle leave chat room
  socket.on('leave_chat', (chatId) => {
    socket.leave(`chat:${chatId}`);
    console.log(`User ${userId} left chat ${chatId}`);
  });

  // Handle send message
  socket.on('send_message', async (data) => {
    try {
      const { chatId, content, replyTo, attachments } = data;

      // Verify user is a participant in this chat
      const chat = await Chat.findById(chatId);
      if (!chat) {
        return socket.emit('error', { message: 'Chat not found' });
      }

      if (!chat.participants.some(p => p.toString() === userId)) {
        return socket.emit('error', { message: 'Not authorized to send messages in this chat' });
      }

      // Create message
      const message = await Message.create({
        chat: chatId,
        sender: userId,
        content: content || '',
        attachments: attachments || [],
        replyTo: replyTo || null,
        status: 'sent',
      });

      // Populate message
      await message.populate('sender', 'firstName lastName email avatar role');
      if (replyTo) {
        await message.populate({
          path: 'replyTo',
          select: 'content sender',
          populate: {
            path: 'sender',
            select: 'firstName lastName'
          }
        });
      }

      // Get other participant
      const otherParticipantId = chat.participants.find(
        p => p.toString() !== userId
      );

      // Update chat's last message
      await Chat.findByIdAndUpdate(chatId, {
        lastMessage: message._id,
        lastMessageAt: message.createdAt,
        $inc: {
          [`unreadCount.${otherParticipantId}`]: 1,
        },
      });

      // Format message for client
      const formattedMessage = {
        id: message._id,
        chatId: chatId,
        sender: `${message.sender.firstName} ${message.sender.lastName}`,
        senderId: message.sender._id.toString(),
        content: message.content,
        time: formatTime(message.createdAt),
        isYou: false, // Will be set on client side
        files: message.attachments || [],
        replyTo: formatReplyTo(message.replyTo),
        createdAt: message.createdAt,
      };

      // Emit to all users in the chat room
      io.to(`chat:${chatId}`).emit('new_message', formattedMessage);

      // Also emit to user's personal room for confirmation
      socket.emit('message_sent', {
        ...formattedMessage,
        isYou: true,
      });

      // Emit chat update to both participants
      const chatUpdate = {
        chatId,
        lastMessage: message.content,
        lastMessageAt: message.createdAt,
        unreadCount: 1,
      };

      io.to(`user:${userId}`).emit('chat_updated', chatUpdate);
      io.to(`user:${otherParticipantId}`).emit('chat_updated', chatUpdate);

    } catch (error) {
      console.error('Error sending message:', error);
      socket.emit('error', { message: 'Failed to send message' });
    }
  });

  // Handle typing indicator
  socket.on('typing', (data) => {
    const { chatId, isTyping } = data;
    socket.to(`chat:${chatId}`).emit('user_typing', {
      userId,
      isTyping,
    });
  });

  // Handle mark messages as read
  socket.on('mark_read', async (data) => {
    try {
      const { chatId } = data;

      // Verify user is a participant
      const chat = await Chat.findById(chatId);
      if (!chat || !chat.participants.some(p => p.toString() === userId)) {
        return;
      }

      // Mark messages as read
      await Message.updateMany(
        {
          chat: chatId,
          sender: { $ne: userId },
          'readBy.user': { $ne: userId },
        },
        {
          $push: {
            readBy: {
              user: userId,
              readAt: new Date(),
            },
          },
          $set: { status: 'read' },
        }
      );

      // Update unread count
      await Chat.findByIdAndUpdate(chatId, {
        $set: { [`unreadCount.${userId}`]: 0 },
      });

      // Notify other participant
      const otherParticipantId = chat.participants.find(
        p => p.toString() !== userId
      );
      io.to(`user:${otherParticipantId}`).emit('messages_read', { chatId });
    } catch (error) {
      console.error('Error marking messages as read:', error);
    }
  });
};

/**
 * Emit online status to relevant users
 */
const emitOnlineStatus = async (io, userId, userRole, isOnline) => {
  try {
    let targetUsers = [];

    if (userRole === 'superadmin') {
      // Notify all admins
      const admins = await User.find({ role: 'admin', isActive: true }).select('_id');
      targetUsers = admins.map(admin => admin._id.toString());
    } else if (userRole === 'admin') {
      // Notify superadmin
      const superadmin = await User.findOne({ role: 'superadmin', isActive: true }).select('_id');
      if (superadmin) {
        targetUsers = [superadmin._id.toString()];
      }
    }

    // Emit to each target user
    targetUsers.forEach(targetUserId => {
      io.to(`user:${targetUserId}`).emit('user_online_status', {
        userId,
        isOnline,
      });
    });
  } catch (error) {
    console.error('Error emitting online status:', error);
  }
};

/**
 * Helper function to format replyTo with sender name
 */
function formatReplyTo(replyTo) {
  if (!replyTo) return null;
  
  // If replyTo is already an object with sender populated
  if (replyTo.sender && typeof replyTo.sender === 'object' && replyTo.sender.firstName) {
    return {
      id: replyTo._id || replyTo.id,
      content: replyTo.content || '',
      sender: `${replyTo.sender.firstName} ${replyTo.sender.lastName}`,
      senderId: replyTo.sender._id || replyTo.sender.id,
    };
  }
  
  // If replyTo is just an ID or unpopulated, return as is (shouldn't happen after fix)
  return replyTo;
}

/**
 * Helper function to format time
 */
function formatTime(date) {
  if (!date) return '';
  const now = new Date();
  const messageDate = new Date(date);
  const diffInSeconds = Math.floor((now - messageDate) / 1000);

  if (diffInSeconds < 60) {
    return 'Just now';
  } else if (diffInSeconds < 3600) {
    const minutes = Math.floor(diffInSeconds / 60);
    return `${minutes} minute${minutes > 1 ? 's' : ''} ago`;
  } else if (diffInSeconds < 86400) {
    const hours = Math.floor(diffInSeconds / 3600);
    return `${hours} hour${hours > 1 ? 's' : ''} ago`;
  } else if (diffInSeconds < 604800) {
    const days = Math.floor(diffInSeconds / 86400);
    return `${days} day${days > 1 ? 's' : ''} ago`;
  } else {
    return messageDate.toLocaleDateString();
  }
}

/**
 * Get online users
 */
const getOnlineUsers = () => {
  return Array.from(onlineUsers.keys());
};

module.exports = {
  handleConnection,
  getOnlineUsers,
};

