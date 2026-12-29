import './config/environment.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));

import express from 'express';
import cors from 'cors';
import mongoose from 'mongoose';
import helmet from 'helmet';
import morgan from 'morgan';
import rateLimit from 'express-rate-limit';
import cookieParser from 'cookie-parser';

// Import routes
import authRoutes from './routes/authRoutes.js';
import claimRoutes from './routes/claimRoutes.js';
import policyRoutes from './routes/policyRoutes.js';
import userRoutes from './routes/userRoutes.js';
import leaveRoutes from './routes/leaveRoutes.js';
import holidayRoutes from './routes/holidayRoutes.js';
import { clientRoutes, projectRoutes, activityRoutes } from './routes/masterDataRoutes.js';
import timesheetRoutes from './routes/timesheetRoutes.js';
import worklogRoutes from './routes/worklogRoutes.js';
import { createWorklogJobRouter } from './routes/worklogJobRoutes.js';
import grievanceRoutes from './routes/grievanceRoutes.js';
import { createWeeklySummaryJobRouter } from './routes/weeklySummaryJobRoutes.js';
import { getEmailService, mailIsConfigured } from './services/mailService.js';

// Import Swagger
import { migrateRolesToArray } from './services/roleMigration.js';
import swaggerUi from 'swagger-ui-express';
import swaggerSpec from './config/swagger.js';

import checkRoute from './routes/checkRoute.js';
import errorCodeRoutes from './routes/errorCodeRoutes.js';
import { errorCodeMiddleware, seedErrorCodes } from './services/errorCodes.js';

// Import middleware
import { auth } from './middleware/auth.js';
import { downloadProxy } from './controllers/claimController.js';

// MCP endpoint for AI assistants
import { createMcpRouter } from './mcp/index.js';
import { isInternalMcpRequest } from './mcp/internal.js';
import { createMcpOAuth } from './mcp/oauth.js';

// Initialize Application Insights in production
let appInsights;
if (process.env.NODE_ENV === 'production' && process.env.APPLICATIONINSIGHTS_CONNECTION_STRING) {
  try {
    const appInsightsModule = await import('applicationinsights');
    appInsights = appInsightsModule.default;
    appInsights.setup(process.env.APPLICATIONINSIGHTS_CONNECTION_STRING);
    appInsights.start();
    console.log('Application Insights initialized');
  } catch (error) {
    console.warn('Failed to initialize Application Insights:', error.message);
  }
}

const app = express();

// Behind proxies (e.g., Vercel, Nginx) trust X-Forwarded-* for secure cookies and IPs
app.set('trust proxy', 1);

// Security middleware
const cspDirectives = {
  defaultSrc: ["'self'"],
  styleSrc: ["'self'", "'unsafe-inline'"],
  scriptSrc: ["'self'"],
  imgSrc: ["'self'", "data:", "https:"],
};
const strictHelmet = helmet({
  contentSecurityPolicy: { directives: cspDirectives },
  crossOriginEmbedderPolicy: false,
});
// The connector sign-in form posts to /oauth/login, which redirects to the client's
// registered redirect_uri (claude.ai, localhost, ...). Browsers apply form-action to that
// redirect, so these two pages cannot use form-action 'self'.
const oauthSignInHelmet = helmet({
  contentSecurityPolicy: { directives: { ...cspDirectives, formAction: null } },
  crossOriginEmbedderPolicy: false,
});
const OAUTH_SIGN_IN_PATHS = ['/authorize', '/oauth/login'];
app.use((req, res, next) => {
  const p = req.path.length > 1 ? req.path.replace(/\/+$/, '') : req.path;
  return (OAUTH_SIGN_IN_PATHS.includes(p) ? oauthSignInHelmet : strictHelmet)(req, res, next);
});

const allowedOrigins = (() => {
  if (process.env.NODE_ENV === 'production') {
    const list = [process.env.FRONTEND_URL, process.env.CORS_ORIGIN]
      .filter(Boolean)
      .flatMap((v) => (v.includes(',') ? v.split(',') : v))
      .map((v) => v.trim())
      .filter(Boolean);
    return list.length ? list : [];
  }
  // In development, allow localhost on 3000, 3001, and 3002
  const envOrigins = [process.env.FRONTEND_URL, process.env.CORS_ORIGIN]
    .filter(Boolean)
    .map((v) => v.trim());
  return [...new Set([...envOrigins, 'http://localhost:3000', 'http://localhost:3001', 'http://localhost:3002', 'http://127.0.0.1:3000', 'http://127.0.0.1:3001', 'http://127.0.0.1:3002'])];
})();

// Optional: regex-based origins for flexible environments (e.g., Vercel previews)
const allowedOriginRegexes = (() => {
  const raw = process.env.CORS_ALLOWED_ORIGINS_REGEX || '';
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((pattern) => {
      try {
        return new RegExp(pattern);
      } catch {
        console.warn(`Invalid CORS regex pattern ignored: ${pattern}`);
        return null;
      }
    })
    .filter(Boolean);
})();

const isOriginAllowed = (origin) => {
  if (allowedOrigins.includes(origin)) return true;
  for (const rx of allowedOriginRegexes) {
    if (rx.test(origin)) return true;
  }
  return false;
};

if (process.env.NODE_ENV !== 'test') {
  console.log('CORS allowed origins:', allowedOrigins);
  if (allowedOriginRegexes.length) {
    console.log('CORS allowed regexes:', allowedOriginRegexes.map((r) => r.toString()));
  }
}

const corsRefusal = () => Object.assign(new Error('Not allowed by CORS'), { status: 403 });

const appCors = cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true); // allow non-browser clients
    if (isOriginAllowed(origin)) return callback(null, true);
    console.warn(`CORS blocked origin: ${origin}`);
    return callback(corsRefusal());
  },
  credentials: true,
  optionsSuccessStatus: 200
});

// MCP and its OAuth endpoints authenticate with bearer tokens or a signed form,
// never cookies, so any origin may call them: claude.ai checks connectors from
// the browser, and the sign-in form posts with the backend's own Origin.
const MCP_PUBLIC_PATHS = ['/mcp', '/authorize', '/token', '/register', '/revoke', '/oauth/login'];
const isMcpPublicPath = (path) => {
  const p = path.length > 1 ? path.replace(/\/+$/, '') : path;
  return MCP_PUBLIC_PATHS.includes(p) || p.startsWith('/.well-known/');
};
const mcpCors = cors({ exposedHeaders: ['WWW-Authenticate', 'Mcp-Session-Id', 'Mcp-Protocol-Version'] });

app.use((req, res, next) => (isMcpPublicPath(req.path) ? mcpCors : appCors)(req, res, next));

// Explicitly enable preflight across all routes
app.options('*', cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    if (isOriginAllowed(origin)) return callback(null, true);
    console.warn(`CORS (preflight) blocked origin: ${origin}`);
    return callback(corsRefusal());
  },
  credentials: true,
  optionsSuccessStatus: 200
}));

// Rate limiting
const limiter = rateLimit({
  windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000, // 15 minutes
  max: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS) || 100, // limit each IP to 100 requests per windowMs
  message: {
    success: false,
    error: 'Too many requests from this IP, please try again later.'
  },
  standardHeaders: true,
  legacyHeaders: false,
  // API calls made by MCP tools are already counted once at /mcp
  skip: isInternalMcpRequest,
});
app.use('/api/', limiter);

// Body parsing middleware. File uploads use multipart, so JSON stays small; only MCP
// tool calls carry base64 attachments and get the large limit.
const keepRawBody = (req, res, buf) => {
  req.rawBody = buf;
};
const largeBodyLimit = process.env.MAX_FILE_SIZE || '50mb';
const smallBodyLimit = '1mb';
const isMcpEndpoint = (path) => path === '/mcp' || path.startsWith('/mcp/');
const jsonParsers = {
  large: express.json({ limit: largeBodyLimit, verify: keepRawBody }),
  small: express.json({ limit: smallBodyLimit, verify: keepRawBody }),
};
const formParsers = {
  large: express.urlencoded({ extended: true, limit: largeBodyLimit }),
  small: express.urlencoded({ extended: true, limit: smallBodyLimit }),
};
app.use((req, res, next) => jsonParsers[isMcpEndpoint(req.path) ? 'large' : 'small'](req, res, next));
app.use((req, res, next) => formParsers[isMcpEndpoint(req.path) ? 'large' : 'small'](req, res, next));

// Cookie parser
app.use(cookieParser(process.env.COOKIE_SECRET || 'default-secret'));

// Logging middleware
morgan.token('url', req => {
  const url = req.originalUrl || req.url || '';
  const pathname = url.split('?')[0];
  return pathname.toLowerCase().startsWith('/api/auth/google/') ? pathname : url;
});
if (process.env.NODE_ENV === 'production') {
  app.use(morgan('combined'));
} else {
  if (process.env.NODE_ENV !== 'test') app.use(morgan('dev'));
}

// Serve uploaded files
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Swagger Documentation
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec, {
  explorer: true,
  customCss: '.swagger-ui .topbar { display: none }',
  customSiteTitle: "YDesk API Documentation"
}));

// Liveness probe: public, so it reports nothing about the process itself.
app.get('/health', (req, res) => {
  res.json({ status: 'OK', timestamp: new Date().toISOString() });
});

// API Health check endpoint (for deployment monitoring); 503 while the database is down
app.get('/api/health', (req, res) => {
  const databaseUp = mongoose.connection.readyState === 1;
  res.status(databaseUp ? 200 : 503).json({
    status: databaseUp ? 'OK' : 'DEGRADED',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    environment: process.env.NODE_ENV || 'development',
    database: databaseUp ? 'connected' : 'disconnected',
    email: { provider: getEmailService().constructor.name, configured: mailIsConfigured() }
  });
});

// API Routes
// Every refusal under /api that matches an error code carries the code and the wording HR manages (BRD 5.8).
app.use('/api', errorCodeMiddleware);
app.use('/api/jobs', createWeeklySummaryJobRouter());
app.use('/api/jobs', createWorklogJobRouter());
app.use('/api/auth', authRoutes);
app.get('/api/claims/download-proxy', auth, downloadProxy);
app.use('/api/claims', claimRoutes);
app.use('/api/excel', checkRoute);
app.use('/api/leaves', leaveRoutes);
app.use('/api/holidays', holidayRoutes);
app.use('/api/clients', clientRoutes);
app.use('/api/projects', projectRoutes);
app.use('/api/activities', activityRoutes);
app.use('/api/timesheets', timesheetRoutes);
app.use('/api/worklog', worklogRoutes);
app.use('/api/grievances', grievanceRoutes);
app.use('/api/feedback', grievanceRoutes);
app.use('/api/policy', policyRoutes);
app.use('/api/users', userRoutes);
app.use('/api/error-codes', errorCodeRoutes);

// MCP (Model Context Protocol) endpoint for AI assistants, with OAuth sign-in
// for connectors. Render sets RENDER_EXTERNAL_URL; PUBLIC_API_URL overrides it.
const publicApiUrl = process.env.PUBLIC_API_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${process.env.PORT || 5000}`;
const mcpOAuth = createMcpOAuth(publicApiUrl);
app.use(mcpOAuth.router);
app.use('/mcp', limiter, createMcpRouter({ resourceMetadataUrl: mcpOAuth.resourceMetadataUrl }));

// Enhanced error handling middleware
app.use((err, req, res, next) => {
  console.error('Server error:', err);

  // Track error in Application Insights if available
  if (appInsights && process.env.NODE_ENV === 'production') {
    appInsights.defaultClient.trackException({ exception: err });
  }

  // Determine error status
  const statusCode = err.name === 'MulterError' ? 400 : err.statusCode || err.status || 500;

  // Prepare error response
  const errorResponse = {
    success: false,
    error: err.message || 'Internal server error',
    ...(process.env.NODE_ENV === 'development' && {
      stack: err.stack,
      details: err.message
    })
  };

  res.status(statusCode).json(errorResponse);
});

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({
    success: false,
    error: 'Route not found',
    path: req.originalUrl
  });
});

// Database connection with retry logic
const connectDB = async (retries = 5) => {
  for (let i = 0; i < retries; i++) {
    try {
      const conn = await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/claims', {
        serverSelectionTimeoutMS: 5000,
        socketTimeoutMS: 45000,
        bufferCommands: false,
      });
      console.log(`MongoDB Connected: ${conn.connection.host}`);
      return;
    } catch (error) {
      console.error(`Database connection attempt ${i + 1} failed:`, error.message);
      if (i === retries - 1) {
        console.error('All database connection attempts failed');
        process.exit(1);
      }
      // Wait before retrying
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }
};

// Graceful shutdown
const gracefulShutdown = (signal) => {
  console.log(`\nReceived ${signal}. Starting graceful shutdown...`);

  // Close server
  if (server) {
    server.close(() => {
      console.log('HTTP server closed');

      // Close database connection
      mongoose.connection.close().then(() => {
        console.log('MongoDB connection closed');

        // Stop Application Insights
        if (appInsights) {
          appInsights.defaultClient.flush();
        }

        process.exit(0);
      });
    });
  }
};

// Start server
const PORT = process.env.PORT || 5000;
let server;

const startServer = async () => {
  try {
    await connectDB();
    const converted = await migrateRolesToArray();
    if (converted) console.log(`Roles: ${converted} account(s) moved to the roles list`);
    await seedErrorCodes();

    server = app.listen(PORT, () => {
      console.log(`🚀 Server running on port ${PORT}`);
      console.log(`🌍 Environment: ${process.env.NODE_ENV || 'development'}`);
      console.log(`📊 Application Insights: ${appInsights ? 'Enabled' : 'Disabled'}`);
      console.log(`🔒 Rate Limiting: ${process.env.RATE_LIMIT_MAX_REQUESTS || 100} requests per ${process.env.RATE_LIMIT_WINDOW_MS || 900000}ms`);
    });

    // Handle graceful shutdown
    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));

  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
};

if (process.env.NODE_ENV !== 'test') startServer();

export { app, startServer };
