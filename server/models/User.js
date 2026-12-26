const mongoose = require('mongoose')
const bcrypt = require('bcrypt');

const userSchema = new mongoose.Schema({
    email: {
        type: String,
        required: true,
        unique: true
    },
    displayName: {
        type: String,
        default: "EXPLORER"
    },
    password: {
        type: String,
        required: true
    },
    event: {
        type: String
    },
    profimage: {
        type: String
    },
    backimage: {
        type: String
    },
    lastlogin: {
        type: Date,
        default: Date.now
    },
    consecutivelogins: {
        type: Number,
        default: 0
    },
    totalTimeOnline: {
        type: Number,
        default: 0
    },
    active: {
        type: Boolean,
        default: true
    },
    verified: {
        type: Boolean
    },
    // Sign in with Apple: Apple's stable user id ("sub"), and the refresh token we
    // must revoke with Apple when the account is deleted (App Store rule 5.1.1).
    appleId: {
        type: String,
        index: { unique: true, sparse: true }
    },
    appleRefreshToken: {
        type: String,
        select: false
    },
    verificationToken: {
        type: String,
        default: null
    },
    token: {
        type: String
    },
    failedLoginAttempts: {
        type: Number,
        default: 0
    },
    loginLockUntil: {
        type: Date,
        default: null
    },
    loginLockLevel: {
        type: Number,
        default: 0
    },
    lastFailedLoginAt: {
        type: Date,
        default: null
    },
    stripeId: {
        type: String,
        default: null
    },
    plan: {
        type: String,
        enum: ['starter', 'pro', 'premium'],
        default: 'starter'
    },
    stripeSubscriptionId: {
        type: String,
        default: null
    },
    // Set while the plan is paid for through PayPal (routes/paypalRoutes.js).
    paypalSubscriptionId: {
        type: String,
        default: null
    },
    paypalPaidUntil: {
        type: Date,
        default: null
    },
    planExpiresAt: {
        type: Date,
        default: null
    },
    extensionKey: {
        type: String,
        default: null
    },
    isAdmin: {
        type: Boolean,
        default: false
    },
    notifications: {
        jobAlerts: {
            type: Boolean,
            default: true
        },
        weeklyDigest: {
            type: Boolean,
            default: true
        },
        // Welcome-back / tips series (schedules/reengagementJob.js).
        productEmails: {
            type: Boolean,
            default: true
        }
    },
    // Last time the signed-in user's app talked to the server (updated at most
    // hourly by requireAuth/optionalAuth). The honest "is this person active" signal.
    lastSeenAt: {
        type: Date
    },
    paymentProvider: {
        type: String,
        enum: ['stripe', 'paypal'],
        default: 'stripe'
    },
})

// Define the comparePassword method
userSchema.methods.comparePassword = async function (candidatePassword) {
    try {
      // Use bcrypt to compare the provided password (plaintext) with the hashed password (stored in the database)
      return await bcrypt.compare(candidatePassword, this.password);
    } catch (error) {
      throw error;
    }
  };

module.exports = mongoose.model('User', userSchema)
