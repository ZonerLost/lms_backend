const mongoose = require('mongoose');
const LearnerNotification = require('../models/LearnerNotification');
const MessageNotification = require('../models/MessageNotification');
const AssignmentNotification = require('../models/AssignmentNotification');
const { getIO } = require('../socket/socketInstance');

/**
 * Get module information by moduleId
 * @param {Object} courseData - Course object with modules
 * @param {String|ObjectId} moduleId - Module ID to find
 * @returns {Object|null} { moduleNo: number, moduleName: string } or null if not found
 */
const getModuleInfoById = (courseData, moduleId) => {
  if (!courseData || !courseData.modules || courseData.modules.length === 0) {
    return null;
  }

  if (!moduleId) {
    return null;
  }

  // Convert moduleId to string for comparison
  const moduleIdStr = moduleId.toString();

  // Find module by ID
  const moduleIndex = courseData.modules.findIndex((module) => {
    if (!module._id) return false;
    return module._id.toString() === moduleIdStr;
  });

  if (moduleIndex === -1) {
    return null;
  }

  const module = courseData.modules[moduleIndex];
  return {
    moduleNo: moduleIndex + 1,
    moduleName: module.title || `Module ${moduleIndex + 1}`,
  };
};

/**
 * Get current module information based on progress
 * @param {Object} courseData - Course object with modules
 * @param {Number} progress - Current progress percentage (0-100)
 * @returns {Object} { moduleNo: number, moduleName: string }
 */
const getCurrentModuleInfo = (courseData, progress) => {
  if (!courseData || !courseData.modules || courseData.modules.length === 0) {
    return { moduleNo: 1, moduleName: 'Module 1' };
  }

  // Count total items in course
  let totalItems = 0;
  const moduleItemCounts = [];

  courseData.modules.forEach((module, index) => {
    let moduleItems = 0;

    // Count items in this module
    if (module.videos && module.videos.length > 0) {
      moduleItems += module.videos.length;
    }
    if (module.pdfs && module.pdfs.length > 0) {
      moduleItems += module.pdfs.length;
    }
    if (module.lessons && module.lessons.length > 0) {
      moduleItems += module.lessons.length;
    }
    if (module.quizzes && module.quizzes.length > 0) {
      moduleItems += module.quizzes.length;
    }
    if (module.assignments && module.assignments.length > 0) {
      moduleItems += module.assignments.length;
    }
    if (module.externalUrls && module.externalUrls.length > 0) {
      moduleItems += module.externalUrls.length;
    }

    moduleItemCounts.push({
      moduleNo: index + 1,
      moduleName: module.title || `Module ${index + 1}`,
      itemCount: moduleItems,
    });

    totalItems += moduleItems;
  });

  if (totalItems === 0) {
    return { moduleNo: 1, moduleName: moduleItemCounts[0]?.moduleName || 'Module 1' };
  }

  // Calculate cumulative progress thresholds for each module
  let cumulativeItems = 0;
  for (let i = 0; i < moduleItemCounts.length; i++) {
    const moduleProgress = (cumulativeItems / totalItems) * 100;
    const nextModuleProgress = ((cumulativeItems + moduleItemCounts[i].itemCount) / totalItems) * 100;

    if (progress >= moduleProgress && progress < nextModuleProgress) {
      return {
        moduleNo: moduleItemCounts[i].moduleNo,
        moduleName: moduleItemCounts[i].moduleName,
      };
    }

    cumulativeItems += moduleItemCounts[i].itemCount;
  }

  // If progress is 100% or beyond, return last module
  const lastModule = moduleItemCounts[moduleItemCounts.length - 1];
  return {
    moduleNo: lastModule.moduleNo,
    moduleName: lastModule.moduleName,
  };
};

/**
 * Create or update course progress notification
 * @param {String} learnerId - Learner user ID
 * @param {String} courseId - Course ID
 * @param {Number} newProgress - New progress percentage (0-100)
 * @param {Object} courseData - Course object with modules
 * @param {String|ObjectId} moduleId - Optional module ID of the completed item
 * @returns {Object} Notification object
 */
const createOrUpdateProgressNotification = async (learnerId, courseId, newProgress, courseData, moduleId = null) => {
  try {
    // Check if notification exists
    let notification = await LearnerNotification.findOne({
      learnerId,
      courseId,
      type: 'course_progress',
    });

    // Get module info - prefer moduleId if provided, otherwise use progress-based calculation
    let moduleInfo = null;
    if (moduleId) {
      moduleInfo = getModuleInfoById(courseData, moduleId);
    }
    
    // Fallback to progress-based calculation if moduleId not found or not provided
    if (!moduleInfo) {
      moduleInfo = getCurrentModuleInfo(courseData, newProgress);
    }

    if (notification) {
      // Notification exists - check if progress increased
      const previousProgress = notification.progress || 0;

      if (newProgress > previousProgress) {
        // Update existing notification
        notification.progress = newProgress;
        notification.moduleNo = moduleInfo.moduleNo;
        notification.description = moduleInfo.moduleName;
        notification.isRead = false; // Reset to unread
        await notification.save();

        return notification;
      } else {
        // Progress didn't increase, don't update
        return null;
      }
    } else {
      // No notification exists - create new one
      notification = await LearnerNotification.create({
        learnerId,
        courseId,
        type: 'course_progress',
        title: 'Course Progress Update',
        description: moduleInfo.moduleName,
        progress: newProgress,
        moduleNo: moduleInfo.moduleNo,
        isRead: false,
        link: '/learner-dashboard/courses',
      });

      return notification;
    }
  } catch (error) {
    console.error('Error creating/updating progress notification:', error);
    return null;
  }
};

/**
 * Create enrollment notification when learner enrolls in a new course
 * @param {String} learnerId - Learner user ID
 * @param {String} courseId - Course ID
 * @param {Object} courseData - Course object with modules
 * @returns {Object} Notification object or null
 */
const createEnrollmentNotification = async (learnerId, courseId, courseData) => {
  try {
    // Check if notification already exists
    const existingNotification = await LearnerNotification.findOne({
      learnerId,
      courseId,
      type: 'course_progress',
    });

    if (existingNotification) {
      // Already enrolled before, don't create duplicate
      return null;
    }

    // Get first module info
    const moduleInfo = getCurrentModuleInfo(courseData, 0);

    // Create new notification
    const notification = await LearnerNotification.create({
      learnerId,
      courseId,
      type: 'course_progress',
      title: 'Course Progress Update',
      description: moduleInfo.moduleName,
      progress: 0,
      moduleNo: moduleInfo.moduleNo,
      isRead: false,
      link: '/learner-dashboard/courses',
    });

    return notification;
  } catch (error) {
    console.error('Error creating enrollment notification:', error);
    return null;
  }
};

/**
 * Emit notification via Socket.IO
 * @param {String} learnerId - Learner user ID
 * @param {Object} notification - Notification object
 */
const emitNotification = (learnerId, notification) => {
  try {
    const io = getIO();
    if (!io) {
      console.warn('Socket.IO instance not available');
      return;
    }

    const notificationData = {
      id: notification._id.toString(),
      title: notification.title,
      description: notification.description,
      progress: notification.progress,
      moduleNo: notification.moduleNo,
      courseId: notification.courseId.toString(),
      type: notification.type,
      link: notification.link,
      isRead: notification.isRead,
      createdAt: notification.createdAt,
    };

    io.to(`user:${learnerId}`).emit('course_progress_notification', notificationData);
  } catch (error) {
    console.error('Error emitting notification:', error);
  }
};

/**
 * Get module information by moduleId
 * @param {Object} courseData - Course object with modules
 * @param {String|ObjectId} moduleId - Module ID
 * @returns {Object|null} { moduleNo: number, moduleName: string } or null
 */
const getModuleInfoFromId = (courseData, moduleId) => {
  if (!courseData || !courseData.modules || courseData.modules.length === 0) {
    return null;
  }

  if (!moduleId) {
    return null;
  }

  const moduleIdStr = moduleId.toString();
  const moduleIndex = courseData.modules.findIndex((module) => {
    if (!module._id) return false;
    return module._id.toString() === moduleIdStr;
  });

  if (moduleIndex === -1) {
    return null;
  }

  const module = courseData.modules[moduleIndex];
  return {
    moduleNo: moduleIndex + 1,
    moduleName: module.title || `Module ${moduleIndex + 1}`,
  };
};

/**
 * Detect new items added to modules (not edited or reordered)
 * @param {Array} oldModules - Old modules array
 * @param {Array} newModules - New modules array
 * @returns {Array} Array of new items: [{ moduleId, moduleName, moduleNo, itemType, itemId, itemTitle }]
 */
const detectNewItems = (oldModules, newModules) => {
  const newItems = [];

  if (!oldModules || !newModules) {
    return newItems;
  }

  // Create a map of old items by their IDs for quick lookup
  const oldItemsMap = new Map();

  // Helper function to extract item ID
  const getItemId = (item) => {
    if (item._id) return item._id.toString();
    if (item.id) return item.id.toString();
    return null;
  };

  // Build map of old items
  oldModules.forEach((oldModule) => {
    const moduleId = oldModule._id ? oldModule._id.toString() : null;
    if (!moduleId) return;

    // Process each item type
    const itemTypes = ['videos', 'pdfs', 'lessons', 'quizzes', 'assignments', 'externalUrls'];
    itemTypes.forEach((itemType) => {
      if (oldModule[itemType] && Array.isArray(oldModule[itemType])) {
        oldModule[itemType].forEach((item) => {
          const itemId = getItemId(item);
          if (itemId) {
            const key = `${moduleId}_${itemType}_${itemId}`;
            oldItemsMap.set(key, true);
          }
        });
      }
    });
  });

  console.log(`[detectNewItems] Checking ${newModules.length} modules for new items`);
  
  // Check new modules for new items
  newModules.forEach((newModule) => {
    const moduleId = newModule._id ? newModule._id.toString() : null;
    if (!moduleId) {
      console.warn('[detectNewItems] Module without _id found, skipping');
      return;
    }

    const moduleName = newModule.title || 'Unknown Module';
    let moduleNo = 1;

    // Find module number
    const moduleIndex = newModules.findIndex((m) => {
      const mId = m._id ? m._id.toString() : null;
      return mId === moduleId;
    });
    if (moduleIndex !== -1) {
      moduleNo = moduleIndex + 1;
    }

    // Check each item type
    const itemTypes = [
      { key: 'videos', type: 'video' },
      { key: 'pdfs', type: 'pdf' },
      { key: 'lessons', type: 'lesson' },
      { key: 'quizzes', type: 'quiz' },
      { key: 'assignments', type: 'assignment' },
      { key: 'externalUrls', type: 'externalUrl' },
    ];

    itemTypes.forEach(({ key, type }) => {
      if (newModule[key] && Array.isArray(newModule[key])) {
        newModule[key].forEach((item) => {
          const itemId = getItemId(item);
          if (itemId) {
            const mapKey = `${moduleId}_${key}_${itemId}`;
            // If item doesn't exist in old items map, it's a new item
            if (!oldItemsMap.has(mapKey)) {
              // Ensure itemId is a valid ObjectId
              let validItemId = null;
              try {
                if (item._id) {
                  validItemId = mongoose.Types.ObjectId.isValid(item._id) 
                    ? (item._id instanceof mongoose.Types.ObjectId ? item._id : new mongoose.Types.ObjectId(item._id))
                    : null;
                } else if (item.id) {
                  validItemId = mongoose.Types.ObjectId.isValid(item.id)
                    ? (item.id instanceof mongoose.Types.ObjectId ? item.id : new mongoose.Types.ObjectId(item.id))
                    : null;
                }
              } catch (err) {
                console.error('Error converting itemId to ObjectId:', err);
                validItemId = null;
              }

                  // Only add if itemId is valid
              if (validItemId) {
                const itemTitle = item.title || item.name || 'Untitled';
                console.log(`[detectNewItems] Found new item: ${type} - ${itemTitle} (ID: ${validItemId})`);
                newItems.push({
                  moduleId: newModule._id,
                  moduleName,
                  moduleNo,
                  itemType: type,
                  itemId: validItemId,
                  itemTitle,
                });
              } else {
                console.warn(`[detectNewItems] Skipping item without valid ID: ${type} - ${item.title || item.name || 'Untitled'}`);
              }
            }
          }
        });
      }
    });
  });

  console.log(`[detectNewItems] Total new items detected: ${newItems.length}`);
  return newItems;
};

/**
 * Create bulk new material notification
 * @param {String} courseId - Course ID
 * @param {String|ObjectId} moduleId - Module ID where item was added
 * @param {Number} moduleNo - Module number
 * @param {String} moduleName - Module name
 * @param {String} itemType - Item type (video, pdf, lesson, quiz, assignment, externalUrl)
 * @param {String|ObjectId} itemId - Item ID
 * @param {String} itemTitle - Item title
 * @param {Array} enrolledLearnerIds - Array of enrolled learner IDs
 * @returns {Object|null} Notification object or null
 */
const createBulkNewMaterialNotification = async (
  courseId,
  moduleId,
  moduleNo,
  moduleName,
  itemType,
  itemId,
  itemTitle,
  enrolledLearnerIds
) => {
  try {
    if (!enrolledLearnerIds || enrolledLearnerIds.length === 0) {
      return null; // No enrolled learners
    }

    // Validate itemId is not null/undefined and is a valid ObjectId
    if (!itemId) {
      console.error('createBulkNewMaterialNotification: itemId is null or undefined');
      return null;
    }

    let validItemId = itemId;
    try {
      if (!(itemId instanceof mongoose.Types.ObjectId)) {
        if (!mongoose.Types.ObjectId.isValid(itemId)) {
          console.error('createBulkNewMaterialNotification: Invalid itemId format:', itemId);
          return null;
        }
        validItemId = new mongoose.Types.ObjectId(itemId);
      }
    } catch (err) {
      console.error('createBulkNewMaterialNotification: Error converting itemId to ObjectId:', err);
      return null;
    }

    // Check if notification already exists for this item
    // For bulk notifications, learnerId should be undefined (not null)
    const existingNotification = await LearnerNotification.findOne({
      courseId,
      type: 'new_material',
      itemId: validItemId,
      learnerId: { $exists: false }, // Bulk notification - learnerId doesn't exist
    });

    if (existingNotification) {
      // Notification already exists for this item
      return null;
    }

    // Create new bulk notification
    console.log(`[createBulkNewMaterialNotification] Creating notification for item: ${itemType} - ${itemTitle} (ID: ${validItemId})`);
    const notification = await LearnerNotification.create({
      courseId,
      type: 'new_material',
      title: 'New Course Material',
      description: moduleName, // Module name
      moduleId,
      moduleNo,
      itemType,
      itemId: validItemId,
      itemTitle,
      learnerIds: enrolledLearnerIds,
      // Don't set learnerId at all for bulk notifications (undefined, not null)
      isRead: false,
      readBy: [], // Initialize empty readBy array
      link: '/learner-dashboard/courses',
    });

    console.log(`[createBulkNewMaterialNotification] Notification created successfully: ${notification._id}`);
    return notification;
  } catch (error) {
    console.error('Error creating bulk new material notification:', error);
    return null;
  }
};

/**
 * Emit bulk new material notification to all enrolled learners via Socket.IO
 * @param {Object} notification - Notification object
 */
const emitBulkNewMaterialNotification = (notification) => {
  try {
    const io = getIO();
    if (!io) {
      console.warn('Socket.IO instance not available');
      return;
    }

    if (!notification.learnerIds || notification.learnerIds.length === 0) {
      return;
    }

    // Format notification data for individual learners
    const notificationData = {
      id: notification._id.toString(),
      title: notification.title,
      description: notification.description,
      moduleNo: notification.moduleNo,
      moduleId: notification.moduleId ? notification.moduleId.toString() : null,
      itemType: notification.itemType,
      itemId: notification.itemId ? notification.itemId.toString() : null,
      itemTitle: notification.itemTitle,
      courseId: notification.courseId.toString(),
      type: notification.type,
      link: notification.link,
      isRead: notification.isRead,
      createdAt: notification.createdAt,
    };

    // Emit to each enrolled learner
    notification.learnerIds.forEach((learnerId) => {
      try {
        const learnerIdStr = learnerId.toString ? learnerId.toString() : learnerId;
        io.to(`user:${learnerIdStr}`).emit('new_material_notification', notificationData);
      } catch (err) {
        console.error(`Error emitting notification to learner ${learnerId}:`, err);
        // Continue with other learners
      }
    });
  } catch (error) {
    console.error('Error emitting bulk new material notification:', error);
  }
};

/**
 * Create or update message reply notification when someone replies to a learner's message
 * @param {String} replierId - User ID of the person replying
 * @param {String} messageId - ID of the original message being replied to
 * @param {String} chatId - ID of the chat/discussion
 * @param {String} originalMessageSenderId - ID of the learner who sent the original message
 * @param {String} originalMessageContent - Content of the original message (for description)
 * @returns {Object} Notification object or null
 */
const createOrUpdateMessageReplyNotification = async (
  replierId,
  messageId,
  chatId,
  originalMessageSenderId,
  originalMessageContent
) => {
  try {
    // Check if notification already exists for this message and learner
    let notification = await MessageNotification.findOne({
      messageId,
      learnerId: originalMessageSenderId,
    });

    if (notification) {
      // Notification exists - add replier to array (using $addToSet to prevent duplicates)
      notification = await MessageNotification.findByIdAndUpdate(
        notification._id,
        {
          $addToSet: { repliers: replierId },
        },
        { new: true }
      ).populate('repliers', 'firstName lastName avatar role');

      // Emit updated notification
      emitMessageReplyNotification(originalMessageSenderId, notification);
      return notification;
    } else {
      // Create new notification
      notification = await MessageNotification.create({
        learnerId: originalMessageSenderId,
        messageId,
        chatId,
        originalMessageSenderId,
        repliers: [replierId],
        title: 'New Reply to Your Message',
        description: originalMessageContent
          ? originalMessageContent.substring(0, 100) + (originalMessageContent.length > 100 ? '...' : '')
          : 'Someone replied to your message',
        isRead: false,
        link: '/learner-dashboard/messages',
      });

      // Populate repliers
      await notification.populate('repliers', 'firstName lastName avatar role');

      // Emit new notification
      emitMessageReplyNotification(originalMessageSenderId, notification);
      return notification;
    }
  } catch (error) {
    console.error('Error creating/updating message reply notification:', error);
    return null;
  }
};

/**
 * Emit message reply notification via Socket.IO
 * @param {String} learnerId - Learner user ID
 * @param {Object} notification - Notification object
 */
const emitMessageReplyNotification = (learnerId, notification) => {
  try {
    const io = getIO();
    if (!io) {
      console.warn('Socket.IO instance not available');
      return;
    }

    const notificationData = {
      id: notification._id.toString(),
      title: notification.title,
      description: notification.description,
      messageId: notification.messageId.toString(),
      chatId: notification.chatId.toString(),
      repliers: notification.repliers.map((r) => ({
        id: r._id.toString(),
        name: `${r.firstName} ${r.lastName}`,
        avatar: r.avatar,
        role: r.role,
      })),
      type: 'discussion',
      link: notification.link,
      isRead: notification.isRead,
      createdAt: notification.createdAt,
    };

    io.to(`user:${learnerId}`).emit('discussion_reply_notification', notificationData);
  } catch (error) {
    console.error('Error emitting message reply notification:', error);
  }
};

/**
 * Emit assignment/quiz notification via Socket.IO
 * @param {Array} learnerIds - Array of learner user IDs
 * @param {Object} notification - Notification object
 */
const emitAssignmentQuizNotification = (learnerIds, notification) => {
  try {
    const io = getIO();
    if (!io) {
      console.warn('Socket.IO instance not available');
      return;
    }

    if (!learnerIds || learnerIds.length === 0) {
      return;
    }

    // Format notification data
    const notificationData = {
      id: notification._id.toString(),
      title: notification.title,
      description: notification.description,
      itemId: notification.itemId.toString(),
      itemType: notification.itemType,
      courseId: notification.courseId.toString(),
      image: notification.image?.url || null,
      link: notification.link,
      createdAt: notification.createdAt,
    };

    // Emit to each learner
    learnerIds.forEach((learnerId) => {
      try {
        const learnerIdStr = learnerId.toString ? learnerId.toString() : learnerId;
        // Find user's read status from users array
        const userEntry = notification.users.find(
          (u) => u.userId && u.userId.toString() === learnerIdStr
        );
        notificationData.isRead = userEntry ? userEntry.isRead : false;
        
        io.to(`user:${learnerIdStr}`).emit('assignment_quiz_notification', notificationData);
      } catch (err) {
        console.error(`Error emitting notification to learner ${learnerId}:`, err);
        // Continue with other learners
      }
    });
  } catch (error) {
    console.error('Error emitting assignment/quiz notification:', error);
  }
};

module.exports = {
  createOrUpdateProgressNotification,
  createEnrollmentNotification,
  emitNotification,
  getCurrentModuleInfo,
  getModuleInfoFromId,
  detectNewItems,
  createBulkNewMaterialNotification,
  emitBulkNewMaterialNotification,
  createOrUpdateMessageReplyNotification,
  emitAssignmentQuizNotification,
};

