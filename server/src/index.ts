import 'dotenv/config';
import express, { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { PrismaClient, Role, VerificationStatus, ListingStatus, Prisma, AdminLevel, ReportStatus, ReportTargetType, AgentAccountStatus, AgentContactChannel, AgentVerificationLevel, AgentDocumentType, AgentPrivateStorageProvider, AgentDocumentStatus, AgentReviewDecision, AgentTrustEvidenceType } from '@prisma/client';
import { z } from 'zod';
import { v2 as cloudinary } from 'cloudinary';

const app = express();
app.set('trust proxy', 1);
const prisma = new PrismaClient();
const PORT = Number(process.env.PORT || 4000);
const ORIGINS = [...(process.env.CLIENT_ORIGIN || 'http://localhost:5173').split(',').map(x=>x.trim()).filter(Boolean), ...(process.env.API_PUBLIC_URL?[process.env.API_PUBLIC_URL.replace(/\/$/,'')]:[])];
const ORIGIN = ORIGINS[0] || 'http://localhost:5173';
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});
const PROPERTY_IMAGE_FOLDER = process.env.CLOUDINARY_PROPERTY_FOLDER || 'sham-haven/properties';
const JWT_SECRET = process.env.JWT_SECRET || '';
if (JWT_SECRET.length < 32) throw new Error('JWT_SECRET must be at least 32 characters.');
const uploadDir = path.resolve(process.env.UPLOAD_DIR || './uploads-private');
const propertyImageDir = path.resolve(process.env.PROPERTY_IMAGE_DIR || './uploads-property');
fs.mkdirSync(uploadDir, { recursive: true });
// Keep serving older property photos that were stored locally before Cloudinary.
fs.mkdirSync(propertyImageDir, { recursive: true });
// Public listing photos must be loadable by the separate frontend origin.
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use('/media/properties', express.static(propertyImageDir, { fallthrough: false, maxAge: '7d', immutable: true }));
app.use(cors({ origin: (origin, callback) => { if (!origin || ORIGINS.includes(origin)) callback(null, true); else callback(new Error('Origin not allowed.')); }, credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use((req, res, next) => {
  if (['POST','PUT','PATCH','DELETE'].includes(req.method) && req.headers.origin && !ORIGINS.includes(req.headers.origin)) return res.status(403).json({ error: 'Request origin not allowed.' });
  next();
});
app.use('/api/auth', rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false }));
app.use('/api', rateLimit({ windowMs: 60 * 1000, limit: 180, standardHeaders: true, legacyHeaders: false }));

type AuthRequest = Request & { user?: { id: string; role: Role } };
const asyncRoute = (fn: (req: AuthRequest, res: Response, next: NextFunction) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req as AuthRequest, res, next)).catch(next);
function auth(req: AuthRequest, res: Response, next: NextFunction) {
  const token = req.cookies?.pc_session;
  if (!token) return res.status(401).json({ error: 'Please sign in to continue.' });
  try {
    const claims = jwt.verify(token, JWT_SECRET) as { id: string };
    prisma.user.findUnique({ where: { id: claims.id }, select: { id: true, role: true, accountStatus: true } }).then((account) => {
      if (!account || account.accountStatus === AgentAccountStatus.SUSPENDED) {
        res.clearCookie('pc_session', { ...cookieOptions, maxAge: undefined });
        return res.status(403).json({ error: 'This account is suspended. Contact Sham Haven support.' });
      }
      req.user = { id: account.id, role: account.role };
      next();
    }).catch(next);
  } catch { res.clearCookie('pc_session'); return res.status(401).json({ error: 'Your session has expired. Please sign in again.' }); }
}
const allow = (...roles: Role[]) => (req: AuthRequest, res: Response, next: NextFunction) => !req.user || !roles.includes(req.user.role) ? res.status(403).json({ error: 'You do not have permission to do that.' }) : next();
const adminRank: Record<AdminLevel, number> = { SUPPORT_ADMIN: 1, ADMIN: 2, SUPER_ADMIN: 3 };
const requireAdminLevel = (minimum: AdminLevel) => asyncRoute(async (req, res, next) => {
  if (req.user?.role !== Role.ADMIN) return res.status(403).json({ error: 'Administrator access required.' });
  const admin = await prisma.user.findUnique({ where: { id: req.user.id }, select: { adminLevel: true } });
  if (!admin || adminRank[admin.adminLevel] < adminRank[minimum]) return res.status(403).json({ error: 'Your administrator level does not allow this action.' });
  next();
});
const cookieOptions = { httpOnly: true, secure: process.env.COOKIE_SECURE === 'true', sameSite: 'lax' as const, path: '/', maxAge: 7 * 24 * 60 * 60 * 1000 };
const isReviewPending = (status: VerificationStatus) =>
  status === VerificationStatus.PENDING ||
  status === VerificationStatus.UNDER_REVIEW;

const safeUser = (u: { id:string; name:string; email:string; phone:string|null; role:Role; adminLevel?:AdminLevel; agentProfile?: any }) => ({
  id:u.id, name:u.name, email:u.email, phone:u.phone, role:u.role, adminLevel:u.adminLevel,
  agentProfile:u.agentProfile ? {
    agencyName:u.agentProfile.agencyName ?? null,
    registrationNumber:u.agentProfile.registrationNumber ?? null,
    verificationStatus:u.agentProfile.level2Status===VerificationStatus.APPROVED?VerificationStatus.APPROVED:(u.agentProfile.level1Status===VerificationStatus.REVOKED||u.agentProfile.level2Status===VerificationStatus.REVOKED)?VerificationStatus.REVOKED:(u.agentProfile.level1Status===VerificationStatus.REJECTED||u.agentProfile.level2Status===VerificationStatus.REJECTED)?VerificationStatus.REJECTED:(isReviewPending(u.agentProfile.level1Status)||isReviewPending(u.agentProfile.level2Status))?VerificationStatus.PENDING:VerificationStatus.NOT_SUBMITTED,
    reviewNote:u.agentProfile.reviewNote ?? null,
    submittedAt:u.agentProfile.submittedAt ?? null,
    reviewedAt:u.agentProfile.reviewedAt ?? null,
    level1Status:u.agentProfile.level1Status ?? VerificationStatus.NOT_SUBMITTED,
    level2Status:u.agentProfile.level2Status ?? VerificationStatus.NOT_SUBMITTED,
    level3Status:u.agentProfile.level3Status ?? VerificationStatus.NOT_SUBMITTED,
    legalName:u.agentProfile.legalName ?? null,
    operatingState:u.agentProfile.operatingState ?? null,
    operatingCity:u.agentProfile.operatingCity ?? null,
    profilePhotoUrl:u.agentProfile.profilePhotoUrl ?? null,
    phoneVerifiedAt:u.agentProfile.phoneVerifiedAt ?? null,
    emailVerifiedAt:u.agentProfile.emailVerifiedAt ?? null,
    trustedAt:u.agentProfile.trustedAt ?? null
  } : null
});

app.get('/api/health', (_req,res) => res.json({ status:'ok', service:'Sham Haven API' }));
const AGENT_TERMS_VERSION = '2026-11-30';
const AGENT_PRIVACY_VERSION = '2026-11-30';
app.post('/api/auth/register', asyncRoute(async (req,res) => {
  const schema = z.object({ name:z.string().trim().min(2).max(80), email:z.string().email().max(160), phone:z.string().trim().max(24).optional(), password:z.string().min(10).max(72), accountType:z.enum(['CUSTOMER','AGENT']).default('CUSTOMER'), termsAccepted:z.boolean().optional(), privacyAccepted:z.boolean().optional(), termsVersion:z.string().optional(), privacyVersion:z.string().optional() }).superRefine((value,ctx)=>{
    if(value.accountType==='AGENT'){
      if(value.termsAccepted!==true)ctx.addIssue({code:z.ZodIssueCode.custom,path:['termsAccepted'],message:'You must accept the Agent Terms and Conditions.'});
      if(value.privacyAccepted!==true)ctx.addIssue({code:z.ZodIssueCode.custom,path:['privacyAccepted'],message:'You must acknowledge the Agent Privacy Policy.'});
      if(value.termsVersion!==AGENT_TERMS_VERSION||value.privacyVersion!==AGENT_PRIVACY_VERSION)ctx.addIssue({code:z.ZodIssueCode.custom,path:['termsVersion'],message:'Please review the current legal documents before registering.'});
    }
  });
  const data = schema.parse(req.body);
  const email = data.email.toLowerCase();
  if (await prisma.user.findUnique({ where:{email} })) return res.status(409).json({ error:'An account with this email already exists.' });
  const passwordHash = await bcrypt.hash(data.password, 12);
  const consentRecords=data.accountType==='AGENT'?[{type:'TERMS_OF_SERVICE' as const,version:AGENT_TERMS_VERSION},{type:'PRIVACY_POLICY' as const,version:AGENT_PRIVACY_VERSION}]:[];
  const user = await prisma.user.create({ data:{ name:data.name, email, phone:data.phone, passwordHash, role:data.accountType, ...(data.accountType === 'AGENT' ? { agentProfile:{create:{termsAcceptedAt:new Date(),termsVersion:AGENT_TERMS_VERSION,privacyAcceptedAt:new Date(),privacyVersion:AGENT_PRIVACY_VERSION,consents:{create:consentRecords.map(c=>({type:c.type,version:c.version,ipAddress:req.ip||null,userAgent:(req.get('user-agent')||'').slice(0,500)||null}))}}} } : {}) }, include:{agentProfile:true} });
  const token = jwt.sign({ id:user.id, role:user.role }, JWT_SECRET, { expiresIn:'7d' });
  res.cookie('pc_session', token, cookieOptions).status(201).json({ user:safeUser(user) });
}));
app.post('/api/auth/login', asyncRoute(async (req,res) => {
  const data = z.object({ email:z.string().email(), password:z.string().min(1).max(72) }).parse(req.body);
  const user = await prisma.user.findUnique({ where:{email:data.email.toLowerCase()}, include:{agentProfile:true} });
  if (!user || !(await bcrypt.compare(data.password,user.passwordHash))) return res.status(401).json({error:'Email or password is incorrect.'});
  if(user.accountStatus===AgentAccountStatus.SUSPENDED)return res.status(403).json({error:'This account is suspended. Contact Sham Haven support.'});
  const token = jwt.sign({id:user.id,role:user.role},JWT_SECRET,{expiresIn:'7d'});
  res.cookie('pc_session',token,cookieOptions).json({user:safeUser(user)});
}));
app.post('/api/auth/logout', (_req,res) => { res.clearCookie('pc_session',{...cookieOptions,maxAge:undefined}); res.json({ok:true}); });
app.get('/api/auth/me',auth,asyncRoute(async(req,res)=>{ const user=await prisma.user.findUnique({where:{id:req.user!.id},include:{agentProfile:true}}); if(!user)return res.status(401).json({error:'Account not found.'}); res.json({user:safeUser(user)}); }));



function validPropertyImageBuffer(file: Express.Multer.File): boolean {
  const b = file.buffer;
  if (!b || b.length < 12) return false;
  if (file.mimetype === 'image/jpeg') return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  if (file.mimetype === 'image/png') return b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (file.mimetype === 'image/webp') return b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP';
  return false;
}

function uploadPropertyImage(buffer: Buffer): Promise<{ secure_url: string; public_id: string }> {
  if (!process.env.CLOUDINARY_CLOUD_NAME || !process.env.CLOUDINARY_API_KEY || !process.env.CLOUDINARY_API_SECRET) {
    return Promise.reject(new Error('Cloudinary storage is not configured. Add the Cloudinary environment variables to the server.'));
  }

  return new Promise((resolve, reject) => {
    const upload = cloudinary.uploader.upload_stream(
      {
        folder: PROPERTY_IMAGE_FOLDER,
        resource_type: 'image',
        allowed_formats: ['jpg', 'jpeg', 'png', 'webp'],
        transformation: [{ quality: 'auto', fetch_format: 'auto' }]
      },
      (error, result) => {
        if (error || !result) {
          reject(error || new Error('Cloudinary did not return an uploaded image.'));
          return;
        }
        resolve({ secure_url: result.secure_url, public_id: result.public_id });
      }
    );
    upload.end(buffer);
  });
}

const propertyImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 12 },
  fileFilter: (_req, file, cb) => {
    const ok = ['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype);
    cb(null, ok);
  }
});

// --- Three-level agent verification -------------------------------------------------
// Private identity files are encrypted with AES-256-GCM before they touch disk.
const privateDocDir = path.resolve(process.env.AGENT_PRIVATE_DOCUMENT_DIR || './agent-documents-private');
fs.mkdirSync(privateDocDir, { recursive: true, mode: 0o700 });
try{fs.chmodSync(privateDocDir,0o700);}catch{/* Windows development filesystems may not support POSIX permissions. */}
const encryptionKeyHex = process.env.AGENT_DOCUMENT_ENCRYPTION_KEY || '';
function getDocumentKey(): Buffer {
  if (!/^[a-fA-F0-9]{64}$/.test(encryptionKeyHex)) throw new Error('AGENT_DOCUMENT_ENCRYPTION_KEY must be a 64-character hexadecimal key.');
  return Buffer.from(encryptionKeyHex, 'hex');
}
function privateStorageConfigError(): string|null {
  if(!process.env.CLOUDINARY_CLOUD_NAME||!process.env.CLOUDINARY_API_KEY||!process.env.CLOUDINARY_API_SECRET)return 'Configure CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET before accepting private identity documents.';
  try{getDocumentKey();}catch{return 'Configure AGENT_DOCUMENT_ENCRYPTION_KEY as a permanent 64-character hexadecimal key before accepting identity documents.';}
  return null;
}
function encryptPrivateBuffer(buffer: Buffer): Buffer {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getDocumentKey(), iv);
  const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()]);
  return Buffer.concat([Buffer.from('SHV1'), iv, cipher.getAuthTag(), encrypted]);
}
function decryptPrivateBuffer(buffer: Buffer): Buffer {
  if (buffer.subarray(0,4).toString() !== 'SHV1') throw new Error('Unsupported private document format.');
  const iv = buffer.subarray(4,16), tag = buffer.subarray(16,32), body = buffer.subarray(32);
  const decipher = crypto.createDecipheriv('aes-256-gcm', getDocumentKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}
const PRIVATE_CLOUDINARY_FOLDER = 'sham-haven/agent-verification-private';
async function savePrivateDocument(file: Express.Multer.File): Promise<{storageKey:string; checksum:string}> {
  const extension = path.extname(file.originalname).toLowerCase();
  const allowedExtensions = new Set(['.pdf','.jpg','.jpeg','.png','.webp','.mp4','.webm']);
  if(!allowedExtensions.has(extension))throw new Error('Unsupported private document extension.');
  const publicId = `${PRIVATE_CLOUDINARY_FOLDER}/${crypto.randomUUID()}${extension}`;
  const checksum = crypto.createHash('sha256').update(file.buffer).digest('hex');
  const encrypted = encryptPrivateBuffer(file.buffer);
  await new Promise<void>((resolve,reject)=>{
    const stream=cloudinary.uploader.upload_stream(
      {public_id:publicId,resource_type:'raw',type:'authenticated',overwrite:false,unique_filename:false},
      (error,result)=>error||!result?reject(error||new Error('Cloudinary did not confirm the private document upload.')):resolve()
    );
    stream.end(encrypted);
  });
  return {storageKey:publicId,checksum};
}
async function deletePrivateDocument(storageProvider:AgentPrivateStorageProvider,storageKey:string):Promise<void>{
  if(storageProvider===AgentPrivateStorageProvider.LOCAL_PRIVATE){
    const file=path.resolve(privateDocDir,storageKey);
    if(file.startsWith(privateDocDir+path.sep))await fs.promises.unlink(file).catch(()=>{});
    return;
  }
  if(storageProvider===AgentPrivateStorageProvider.CLOUDINARY_PRIVATE){
    await cloudinary.uploader.destroy(storageKey,{resource_type:'raw',type:'authenticated',invalidate:true});
  }
}
async function readPrivateDocument(storageProvider:AgentPrivateStorageProvider,storageKey:string):Promise<Buffer>{
  if(storageProvider===AgentPrivateStorageProvider.LOCAL_PRIVATE){
    const file=path.resolve(privateDocDir,storageKey);
    if(!file.startsWith(privateDocDir+path.sep))throw new Error('Invalid private document path.');
    return fs.promises.readFile(file);
  }
  if(storageProvider===AgentPrivateStorageProvider.CLOUDINARY_PRIVATE){
    const signedUrl=cloudinary.utils.private_download_url(storageKey,'',{resource_type:'raw',type:'authenticated',expires_at:Math.floor(Date.now()/1000)+60});
    const response=await fetch(signedUrl,{redirect:'error'});
    if(!response.ok)throw new Error(`Private Cloudinary download failed (${response.status}).`);
    return Buffer.from(await response.arrayBuffer());
  }
  throw new Error('Unsupported private document storage provider.');
}
function validPrivateBuffer(file: Express.Multer.File): boolean {
  const b=file.buffer; if(!b || b.length<12) return false;
  if(file.mimetype==='application/pdf') return b.subarray(0,5).toString()==='%PDF-';
  if(file.mimetype==='image/jpeg') return b[0]===0xff&&b[1]===0xd8&&b[2]===0xff;
  if(file.mimetype==='image/png') return b.subarray(0,8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]));
  if(file.mimetype==='image/webp') return b.subarray(0,4).toString()==='RIFF'&&b.subarray(8,12).toString()==='WEBP';
  if(file.mimetype==='video/mp4') return b.subarray(4,8).toString()==='ftyp';
  if(file.mimetype==='video/webm') return b.subarray(0,4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3]));
  return false;
}
const privateUpload = multer({storage:multer.memoryStorage(),limits:{fileSize:9*1024*1024,files:8,fields:12,fieldSize:16*1024},fileFilter:(_req,file,cb)=>cb(null,['application/pdf','image/jpeg','image/png','image/webp','video/mp4','video/webm'].includes(file.mimetype))});
const otpLimiter = rateLimit({windowMs:15*60*1000,limit:6,standardHeaders:true,legacyHeaders:false,message:{error:'Too many verification-code requests. Try again later.'}});
const verificationUploadLimiter=rateLimit({windowMs:60*60*1000,limit:8,standardHeaders:true,legacyHeaders:false,message:{error:'Too many verification uploads. Try again later.'}});
const profilePhotoSignatureLimiter=rateLimit({windowMs:60*60*1000,limit:8,standardHeaders:true,legacyHeaders:false,message:{error:'Too many profile photo upload requests. Try again later.'}});
const profilePhotoSaveLimiter=rateLimit({windowMs:60*60*1000,limit:8,standardHeaders:true,legacyHeaders:false,message:{error:'Too many profile photo saves. Try again later.'}});
const level2DraftUploadLimiter=rateLimit({windowMs:60*60*1000,limit:15,standardHeaders:true,legacyHeaders:false,message:{error:'Too many Level 2 document uploads. Try again later.'}});
const phoneChangeLimiter=rateLimit({windowMs:60*60*1000,limit:5,standardHeaders:true,legacyHeaders:false,message:{error:'Too many phone-number changes. Try again later.'}});
function otpHash(code:string): string { return crypto.createHmac('sha256',JWT_SECRET).update(code).digest('hex'); }
async function deliverAgentEmailVerificationLink(destination:string,token:string,profileId:string):Promise<void>{
  if(!process.env.RESEND_API_KEY||!process.env.AGENT_VERIFICATION_FROM_EMAIL||!process.env.API_PUBLIC_URL)throw new Error('Email verification is not configured. Add RESEND_API_KEY, AGENT_VERIFICATION_FROM_EMAIL and API_PUBLIC_URL in Render.');
  const base=process.env.API_PUBLIC_URL.replace(/\/$/,'');
  const link=`${base}/api/agent/verification/email/confirm?profile=${encodeURIComponent(profileId)}&token=${encodeURIComponent(token)}`;
  const response=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:`Bearer ${process.env.RESEND_API_KEY}`,'Content-Type':'application/json'},body:JSON.stringify({from:process.env.AGENT_VERIFICATION_FROM_EMAIL,to:[destination],subject:'Verify your Sham Haven email address',html:`<p>Confirm your email address for Sham Haven agent verification.</p><p><a href="${link}">Verify my email address</a></p><p>This one-time link expires in 10 minutes. If you did not request it, ignore this email.</p>`})});
  if(!response.ok)throw new Error('Email provider could not deliver the verification link. Check the Resend configuration.');
}
async function deliverAgentPhoneOtp(destination:string,code:string):Promise<void>{
  const sid=process.env.TWILIO_ACCOUNT_SID, token=process.env.TWILIO_AUTH_TOKEN, from=process.env.TWILIO_FROM_NUMBER;
  if(!sid||!token||!from)throw new Error('SMS verification delivery is not configured. Add TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM_NUMBER in Render.');
  const form=new URLSearchParams({To:destination,From:from,Body:`Your Sham Haven verification code is ${code}. It expires in 10 minutes.`});
  const response=await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`,{method:'POST',headers:{Authorization:`Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,'Content-Type':'application/x-www-form-urlencoded'},body:form});
  if(!response.ok)throw new Error('SMS provider could not deliver the verification code. Check the Twilio configuration.');
}

app.put('/api/agent/verification/phone',auth,allow(Role.AGENT),phoneChangeLimiter,asyncRoute(async(req,res)=>{
  const {phone}=z.object({phone:z.string().trim().regex(/^\+[1-9]\d{7,14}$/)}).parse(req.body);
  await prisma.user.update({where:{id:req.user!.id},data:{phone}});
  const profile=await prisma.agentProfile.findUnique({where:{userId:req.user!.id},select:{id:true}});
  if(profile){await prisma.$transaction([prisma.agentProfile.update({where:{id:profile.id},data:{phoneVerifiedAt:null,level1Status:VerificationStatus.NOT_SUBMITTED,level2Status:VerificationStatus.NOT_SUBMITTED,level3Status:VerificationStatus.NOT_SUBMITTED,verificationStatus:VerificationStatus.NOT_SUBMITTED,trustedAt:null,reviewNote:null}}),prisma.agentContactVerification.updateMany({where:{profileId:profile.id,channel:AgentContactChannel.PHONE,verifiedAt:null},data:{expiresAt:new Date()}}),prisma.property.updateMany({where:{ownerId:req.user!.id,status:ListingStatus.PUBLISHED},data:{status:ListingStatus.PAUSED}})]);await prisma.auditLog.create({data:{actorId:req.user!.id,action:'AGENT_PHONE_NUMBER_CHANGED',targetType:'AgentProfile',targetId:profile.id}});}
  res.json({message:'Phone number updated. Verify it using the code we send.'});
}));
app.post('/api/agent/verification/profile-photo/signature',auth,allow(Role.AGENT),profilePhotoSignatureLimiter,asyncRoute(async(req,res)=>{
  const cloudName=process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey=process.env.CLOUDINARY_API_KEY;
  const apiSecret=process.env.CLOUDINARY_API_SECRET;
  if(!cloudName||!apiKey||!apiSecret)return res.status(503).json({error:'Profile photo storage is not configured.'});

  const timestamp=Math.floor(Date.now()/1000);
  const publicId=`sham-haven/agent-profiles/agent_${req.user!.id}_${crypto.randomUUID()}`;
  const paramsToSign={public_id:publicId,timestamp};
  const signature=cloudinary.utils.api_sign_request(paramsToSign,apiSecret);

  res.json({cloudName,apiKey,timestamp,publicId,signature});
}));

app.post('/api/agent/verification/profile-photo/save',auth,allow(Role.AGENT),profilePhotoSaveLimiter,asyncRoute(async(req,res)=>{
  const {publicId}=z.object({publicId:z.string().min(1).max(300)}).parse(req.body);
  const expectedPrefix=`sham-haven/agent-profiles/agent_${req.user!.id}_`;

  if(!publicId.startsWith(expectedPrefix))return res.status(403).json({error:'This profile photo does not belong to your account.'});
  if(!process.env.CLOUDINARY_API_SECRET)return res.status(503).json({error:'Cloudinary is not configured.'});

  let uploaded:any;
  try{
    uploaded=await cloudinary.api.resource(publicId,{resource_type:'image',type:'upload'});
  }catch{
    return res.status(400).json({error:'Cloudinary could not verify the uploaded profile photo.'});
  }

  if(uploaded.public_id!==publicId||!uploaded.secure_url||!['jpg','jpeg','png','webp'].includes(uploaded.format)||uploaded.bytes>5*1024*1024){
    return res.status(400).json({error:'Invalid profile photo. Use a JPG, PNG or WEBP image under 5 MB.'});
  }

  const existing=await prisma.agentProfile.findUnique({where:{userId:req.user!.id},select:{id:true,profilePhotoUrl:true,level1Status:true}});
  if(!existing)return res.status(404).json({error:'Agent profile not found.'});

  const profile=await prisma.$transaction(async(tx)=>{
    const changed=Boolean(existing.profilePhotoUrl&&existing.profilePhotoUrl!==uploaded.secure_url&&existing.level1Status===VerificationStatus.APPROVED);
    const updated=await tx.agentProfile.update({where:{id:existing.id},data:{profilePhotoUrl:uploaded.secure_url,...(changed?{level1Status:VerificationStatus.NOT_SUBMITTED,level2Status:VerificationStatus.NOT_SUBMITTED,level3Status:VerificationStatus.NOT_SUBMITTED,verificationStatus:VerificationStatus.NOT_SUBMITTED,trustedAt:null,reviewNote:null}: {})}});
    if(changed)await tx.property.updateMany({where:{ownerId:req.user!.id,status:ListingStatus.PUBLISHED},data:{status:ListingStatus.PAUSED}});
    return updated;
  });

  await prisma.auditLog.create({data:{actorId:req.user!.id,action:'AGENT_PROFILE_PHOTO_UPDATED',targetType:'AgentProfile',targetId:profile.id}});
  res.json({profilePhotoUrl:profile.profilePhotoUrl,message:'Profile photo uploaded. If this replaced an approved identity photo, your verification has been reset for review.'});
}));
app.get('/api/agent/verification/status',auth,allow(Role.AGENT),asyncRoute(async(req,res)=>{
  const profile=await prisma.agentProfile.findUnique({where:{userId:req.user!.id},select:{id:true,user:{select:{email:true,phone:true}},level1Status:true,level2Status:true,level3Status:true,legalName:true,operatingState:true,operatingCity:true,profilePhotoUrl:true,bankAccountHolderName:true,guarantorName:true,guarantorPhone:true,guarantorRelationship:true,isRegisteredCompany:true,reviewNote:true,trustedAt:true,documents:{select:{id:true,level:true,type:true,status:true,originalName:true,uploadedAt:true,reviewNote:true}},trustEvidence:true,reviews:{orderBy:{createdAt:'desc'},take:20,select:{level:true,decision:true,note:true,createdAt:true}}}});
  if(!profile)return res.status(404).json({error:'Agent profile not found.'});
  res.json({levels:{level1:profile.level1Status,level2:profile.level2Status,level3:profile.level3Status},profile:{legalName:profile.legalName,email:profile.user.email,phone:profile.user.phone,operatingState:profile.operatingState,operatingCity:profile.operatingCity,profilePhotoUrl:profile.profilePhotoUrl,bankAccountHolderName:profile.bankAccountHolderName,guarantorName:profile.guarantorName,guarantorPhone:profile.guarantorPhone,guarantorRelationship:profile.guarantorRelationship,isRegisteredCompany:profile.isRegisteredCompany,reviewNote:profile.reviewNote,trustedAt:profile.trustedAt},documents:profile.documents,evidence:profile.trustEvidence,reviews:profile.reviews});
}));
app.post('/api/agent/verification/otp/:channel/request',auth,allow(Role.AGENT),otpLimiter,asyncRoute(async(req,res)=>{
  const channel=req.params.channel==='email'?AgentContactChannel.EMAIL:req.params.channel==='phone'?AgentContactChannel.PHONE:null;
  if(!channel)return res.status(400).json({error:'Choose email or phone verification.'});
  const user=await prisma.user.findUnique({where:{id:req.user!.id},select:{email:true,phone:true}});
  const destination=channel===AgentContactChannel.EMAIL?user?.email:user?.phone;
  if(!destination)return res.status(400).json({error:channel==='EMAIL'?'Add an email address to your account first.':'Add a phone number to your account first.'});
  if(channel===AgentContactChannel.PHONE&&!/^\+[1-9]\d{7,14}$/.test(destination))return res.status(400).json({error:'Use an international phone format, for example +2348012345678.'});
  const last=await prisma.agentContactVerification.findFirst({where:{profile:{userId:req.user!.id},channel},orderBy:{createdAt:'desc'}});
  if(last && Date.now()-last.createdAt.getTime()<60_000)return res.status(429).json({error:'Wait one minute before requesting another code.'});
  const token=channel===AgentContactChannel.EMAIL?crypto.randomBytes(32).toString('hex'):String(crypto.randomInt(0,1_000_000)).padStart(6,'0');
  const profile=await prisma.agentProfile.findUnique({where:{userId:req.user!.id},select:{id:true,emailVerifiedAt:true,phoneVerifiedAt:true}});
  if(!profile)return res.status(404).json({error:'Agent profile not found.'});
  if(channel===AgentContactChannel.EMAIL&&profile.emailVerifiedAt)return res.status(409).json({error:'Your email address is already verified.'});
  if(channel===AgentContactChannel.PHONE&&profile.phoneVerifiedAt)return res.status(409).json({error:'Your phone number is already verified.'});
  await prisma.agentContactVerification.updateMany({where:{profileId:profile.id,channel,verifiedAt:null},data:{expiresAt:new Date()}});
  await prisma.agentContactVerification.create({data:{profileId:profile.id,channel,destination,codeHash:otpHash(token),expiresAt:new Date(Date.now()+10*60_000)}});
  try{if(channel===AgentContactChannel.EMAIL)await deliverAgentEmailVerificationLink(destination,token,profile.id);else await deliverAgentPhoneOtp(destination,token);}catch(error){await prisma.agentContactVerification.deleteMany({where:{profileId:profile.id,channel,codeHash:otpHash(token)}});return res.status(503).json({error:error instanceof Error?error.message:'The verification message could not be delivered. Check the email or SMS provider configuration.'});}
  res.json({message:channel===AgentContactChannel.EMAIL?'A one-time verification link has been sent to your email. Open it within 10 minutes, then refresh this screen.':'A six-digit verification code has been sent to your phone. It expires in 10 minutes.'});
}));
app.get('/api/agent/verification/email/confirm',asyncRoute(async(req,res)=>{
  const profileId=String(req.query.profile||''),token=String(req.query.token||'');
  if(!profileId||!/^[a-f0-9]{64}$/i.test(token))return res.status(400).type('html').send('<h2>Invalid verification link</h2><p>Request a new email verification link from your Sham Haven dashboard.</p>');
  const record=await prisma.agentContactVerification.findFirst({where:{profileId,channel:AgentContactChannel.EMAIL,codeHash:otpHash(token),verifiedAt:null,expiresAt:{gt:new Date()}}});
  if(!record)return res.status(400).type('html').send('<h2>This verification link has expired or was already used</h2><p>Return to Sham Haven and request a new link.</p>');
  const emailOwner=await prisma.agentProfile.findUnique({where:{id:profileId},select:{userId:true,user:{select:{email:true}}}});
  if(!emailOwner||emailOwner.user.email!==record.destination)return res.status(400).type('html').send('<h2>This link is no longer valid</h2><p>Request a new verification link for your current email address.</p>');
  res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');
  res.status(200).type('html').send(`<main style="font-family:Arial,sans-serif;max-width:560px;margin:60px auto;padding:24px"><h2>Confirm your Sham Haven email</h2><p>Tap the button below to finish verifying your email address.</p><form method="POST" action="/api/agent/verification/email/confirm"><input type="hidden" name="profile" value="${profileId}"><input type="hidden" name="token" value="${token}"><button type="submit" style="padding:12px 20px;background:#b89453;color:#111;border:0;border-radius:6px">Confirm email address</button></form></main>`);
}));
app.post('/api/agent/verification/email/confirm',express.urlencoded({extended:false}),asyncRoute(async(req,res)=>{
  const profileId=String(req.body.profile||''),token=String(req.body.token||'');
  if(!profileId||!/^[a-f0-9]{64}$/i.test(token))return res.status(400).type('html').send('<h2>Invalid verification link</h2><p>Request a new email verification link from your Sham Haven dashboard.</p>');
  const record=await prisma.agentContactVerification.findFirst({where:{profileId,channel:AgentContactChannel.EMAIL,codeHash:otpHash(token),verifiedAt:null,expiresAt:{gt:new Date()}}});
  if(!record)return res.status(400).type('html').send('<h2>This verification link has expired or was already used</h2><p>Return to Sham Haven and request a new link.</p>');
  const emailOwner=await prisma.agentProfile.findUnique({where:{id:profileId},select:{userId:true,user:{select:{email:true}}}});
  if(!emailOwner||emailOwner.user.email!==record.destination)return res.status(400).type('html').send('<h2>This link is no longer valid</h2><p>Request a new verification link for your current email address.</p>');
  await prisma.$transaction([prisma.agentContactVerification.update({where:{id:record.id},data:{verifiedAt:new Date()}}),prisma.agentProfile.update({where:{id:profileId},data:{emailVerifiedAt:new Date()}})]);
  await prisma.auditLog.create({data:{actorId:emailOwner.userId,action:'AGENT_EMAIL_VERIFIED',targetType:'AgentProfile',targetId:profileId}});
  res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');res.status(200).type('html').send('<main style="font-family:Arial,sans-serif;max-width:560px;margin:60px auto;padding:24px"><h2>Email verified successfully</h2><p>Your Sham Haven email address is now verified. Return to the verification screen and refresh your status.</p></main>');
}));
app.post('/api/agent/verification/otp/:channel/confirm',auth,allow(Role.AGENT),asyncRoute(async(req,res)=>{
  const channel=req.params.channel==='email'?AgentContactChannel.EMAIL:req.params.channel==='phone'?AgentContactChannel.PHONE:null;
  if(!channel)return res.status(400).json({error:'Choose email or phone verification.'});
  if(channel===AgentContactChannel.EMAIL)return res.status(400).json({error:'Email verification uses the one-time link sent to your inbox.'});
  const {code}=z.object({code:z.string().regex(/^\d{6}$/)}).parse(req.body);
  const profile=await prisma.agentProfile.findUnique({where:{userId:req.user!.id},include:{user:{select:{phone:true}}}});if(!profile)return res.status(404).json({error:'Agent profile not found.'});
  const record=await prisma.agentContactVerification.findFirst({where:{profileId:profile.id,channel,verifiedAt:null,expiresAt:{gt:new Date()}},orderBy:{createdAt:'desc'}});
  if(!record)return res.status(400).json({error:'No active code found. Request a new verification code.'});
  if(record.destination!==profile.user.phone)return res.status(400).json({error:'This code was sent to an old phone number. Request a new code.'});
  if(record.attempts>=5)return res.status(429).json({error:'Too many incorrect attempts. Request a new code.'});
  if(record.codeHash!==otpHash(code)){await prisma.agentContactVerification.update({where:{id:record.id},data:{attempts:{increment:1}}});return res.status(400).json({error:'That verification code is incorrect.'});}
  await prisma.$transaction([prisma.agentContactVerification.update({where:{id:record.id},data:{verifiedAt:new Date()}}),prisma.agentProfile.update({where:{id:profile.id},data:{phoneVerifiedAt:new Date()}})]);
  await prisma.auditLog.create({data:{actorId:req.user!.id,action:'AGENT_PHONE_VERIFIED',targetType:'AgentProfile',targetId:profile.id}});
  res.json({verified:true,message:'Phone verified successfully.'});
}));
app.put('/api/agent/verification/level-1',auth,allow(Role.AGENT),asyncRoute(async(req,res)=>{
  const data=z.object({legalName:z.string().trim().min(3).max(120),operatingState:z.string().trim().min(2).max(80),operatingCity:z.string().trim().min(2).max(80)}).parse(req.body);
  const profile=await prisma.agentProfile.findUnique({where:{userId:req.user!.id},select:{id:true,profilePhotoUrl:true,level1Status:true}});if(!profile)return res.status(404).json({error:'Agent profile not found.'});
  if(profile.level1Status===VerificationStatus.REVOKED)return res.status(403).json({error:'Your Level 1 verification has been revoked. Contact Sham Haven support.'});
  if(isReviewPending(profile.level1Status))return res.status(409).json({error:'Your Level 1 application is already awaiting administrator review.'});
  if(!profile.profilePhotoUrl)return res.status(409).json({error:'Upload a clear profile photo before submitting Level 1.'});
  const updated=await prisma.$transaction(async(tx)=>{
    const result=await tx.agentProfile.update({where:{id:profile.id},data:{legalName:data.legalName,operatingState:data.operatingState,operatingCity:data.operatingCity,level1Status:VerificationStatus.PENDING,level2Status:VerificationStatus.NOT_SUBMITTED,level3Status:VerificationStatus.NOT_SUBMITTED,verificationStatus:VerificationStatus.NOT_SUBMITTED,trustedAt:null,submittedAt:new Date(),reviewNote:null}});
    await tx.property.updateMany({where:{ownerId:req.user!.id,status:ListingStatus.PUBLISHED},data:{status:ListingStatus.PAUSED}});
    return result;
  });
  await prisma.auditLog.create({data:{actorId:req.user!.id,action:'AGENT_LEVEL_1_SUBMITTED',targetType:'AgentProfile',targetId:profile.id,metadata:{higherLevelsReset:true}}});
  res.json({status:updated.level1Status,message:'Level 1 profile submitted for manual review.'});
}));
app.post('/api/agent/verification/level-2/documents',auth,allow(Role.AGENT),level2DraftUploadLimiter,privateUpload.single('file'),asyncRoute(async(req,res)=>{
  const storageError=privateStorageConfigError();if(storageError)return res.status(503).json({error:storageError});
  const file=req.file;if(!file)return res.status(400).json({error:'Choose a valid document to upload.'});
  const type=z.enum(['NIN_DOCUMENT','VIDEO_SELFIE','ADDRESS_PROOF','CAC_CERTIFICATE']).parse(req.body.type) as AgentDocumentType;
  const profile=await prisma.agentProfile.findUnique({where:{userId:req.user!.id},select:{id:true,level1Status:true,level2Status:true}});
  if(!profile)return res.status(404).json({error:'Agent profile not found.'});
  if(profile.level1Status!==VerificationStatus.APPROVED)return res.status(409).json({error:'Level 1 must be approved before uploading Level 2 documents.'});
  if(isReviewPending(profile.level2Status))return res.status(409).json({error:'Your Level 2 application is already awaiting administrator review.'});
  const documentMimes=['application/pdf','image/jpeg','image/png','image/webp'];
  if(!validPrivateBuffer(file))return res.status(400).json({error:'The file does not match its declared file type.'});
  if(type==='VIDEO_SELFIE'&&!['video/mp4','video/webm'].includes(file.mimetype))return res.status(400).json({error:'The guided face video must be an MP4 or WebM video.'});
  if(type!=='VIDEO_SELFIE'&&!documentMimes.includes(file.mimetype))return res.status(400).json({error:'This document must be a PDF or image.'});
  const stored=await savePrivateDocument(file);
  let document;
  try{
    document=await prisma.agentVerificationDocument.create({data:{
      profileId:profile.id,
      level:AgentVerificationLevel.LEVEL_2,
      type,
      status:AgentDocumentStatus.DRAFT,
      storageProvider:AgentPrivateStorageProvider.CLOUDINARY_PRIVATE,
      storageKey:stored.storageKey,
      originalName:path.basename(file.originalname).slice(0,180),
      mimeType:file.mimetype,
      sizeBytes:file.size,
      checksumSha256:stored.checksum
    },select:{id:true,type:true,status:true,originalName:true,sizeBytes:true}});
  }catch(error){
    await deletePrivateDocument(AgentPrivateStorageProvider.CLOUDINARY_PRIVATE,stored.storageKey).catch(()=>{});
    throw error;
  }
  await prisma.auditLog.create({data:{actorId:req.user!.id,action:'AGENT_LEVEL_2_DOCUMENT_DRAFT_UPLOADED',targetType:'AgentVerificationDocument',targetId:document.id,metadata:{type}}});
  res.status(201).json({document,message:'Document uploaded securely.'});
}));
app.post('/api/agent/verification/level-2',auth,allow(Role.AGENT),asyncRoute(async(req,res)=>{
  const body=z.object({
    bankAccountHolderName:z.string().trim().min(3).max(120),
    isRegisteredCompany:z.boolean(),
    guarantorName:z.string().trim().min(3).max(120),
    guarantorPhone:z.string().trim().min(8).max(24),
    guarantorRelationship:z.string().trim().min(2).max(80),
    documentIds:z.object({
      ninDocument:z.string().min(1),
      videoSelfie:z.string().min(1),
      addressProof:z.string().min(1),
      cacCertificate:z.string().min(1).optional()
    })
  }).parse(req.body);

  const profile=await prisma.agentProfile.findUnique({
    where:{userId:req.user!.id},
    select:{id:true,level1Status:true,level2Status:true,legalName:true}
  });
  if(!profile)return res.status(404).json({error:'Agent profile not found.'});
  if(isReviewPending(profile.level2Status))return res.status(409).json({error:'Your Level 2 documents are already awaiting administrator review.'});
  if(profile.level1Status!==VerificationStatus.APPROVED)return res.status(409).json({error:'Level 1 must be approved before Level 2 can be submitted.'});

  if(body.bankAccountHolderName.toLowerCase().replace(/\s+/g,' ')!==profile.legalName?.toLowerCase().replace(/\s+/g,' '))
    return res.status(400).json({error:'The bank account holder name must match your approved legal name.'});

  if(body.isRegisteredCompany&&!body.documentIds.cacCertificate)
    return res.status(400).json({error:'Registered companies must upload their CAC certificate.'});
  if(!body.isRegisteredCompany&&body.documentIds.cacCertificate)
    return res.status(400).json({error:'A CAC certificate was supplied for a personal application.'});

  const expected=[
    {id:body.documentIds.ninDocument,type:AgentDocumentType.NIN_DOCUMENT},
    {id:body.documentIds.videoSelfie,type:AgentDocumentType.VIDEO_SELFIE},
    {id:body.documentIds.addressProof,type:AgentDocumentType.ADDRESS_PROOF},
    ...(body.isRegisteredCompany?[{id:body.documentIds.cacCertificate!,type:AgentDocumentType.CAC_CERTIFICATE}]:[])
  ];
  const ids=expected.map(x=>x.id);
  if(new Set(ids).size!==ids.length)return res.status(400).json({error:'Each verification document must be a separate upload.'});

  const documents=await prisma.agentVerificationDocument.findMany({
    where:{
      id:{in:ids},
      profileId:profile.id,
      level:AgentVerificationLevel.LEVEL_2,
      status:AgentDocumentStatus.DRAFT
    },
    select:{id:true,type:true,mimeType:true}
  });

  if(documents.length!==expected.length)
    return res.status(400).json({error:'One or more uploaded documents are missing or no longer available. Upload them again.'});

  const documentMimes=['application/pdf','image/jpeg','image/png','image/webp'];
  for(const item of expected){
    const doc=documents.find(d=>d.id===item.id);
    if(!doc||doc.type!==item.type)
      return res.status(400).json({error:'The uploaded documents do not match the required verification fields.'});
    if(item.type===AgentDocumentType.VIDEO_SELFIE){
      if(!['video/mp4','video/webm'].includes(doc.mimeType))
        return res.status(400).json({error:'The guided face video must be an MP4 or WebM video.'});
    }else if(!documentMimes.includes(doc.mimeType)){
      return res.status(400).json({error:'The verification documents must be PDFs or images.'});
    }
  }

  const level2SubmittedAt=new Date();

  await prisma.$transaction(async(tx)=>{
    const updatedDocuments=await tx.agentVerificationDocument.updateMany({
      where:{
        id:{in:ids},
        profileId:profile.id,
        level:AgentVerificationLevel.LEVEL_2,
        status:AgentDocumentStatus.DRAFT
      },
      data:{
        status:AgentDocumentStatus.UPLOADED,
        uploadedAt:level2SubmittedAt,
        updatedAt:level2SubmittedAt
      }
    });
    if(updatedDocuments.count!==ids.length)
      throw new Error('Some uploaded documents changed before submission. Please refresh and try again.');

    await tx.agentProfile.update({
      where:{id:profile.id},
      data:{
        bankAccountHolderName:body.bankAccountHolderName,
        isRegisteredCompany:body.isRegisteredCompany,
        guarantorName:body.guarantorName,
        guarantorPhone:body.guarantorPhone,
        guarantorRelationship:body.guarantorRelationship,
        level2Status:VerificationStatus.PENDING,
        level3Status:VerificationStatus.NOT_SUBMITTED,
        verificationStatus:VerificationStatus.NOT_SUBMITTED,
        trustedAt:null,
        reviewNote:null,
        level2SubmittedAt
      }
    });

    await tx.property.updateMany({
      where:{ownerId:req.user!.id,status:ListingStatus.PUBLISHED},
      data:{status:ListingStatus.PAUSED}
    });
  });

  await prisma.auditLog.create({
    data:{
      actorId:req.user!.id,
      action:'AGENT_LEVEL_2_SUBMITTED',
      targetType:'AgentProfile',
      targetId:profile.id,
      metadata:{documentCount:ids.length,identityReview:'MANUAL_NIN_DOCUMENT_AND_GUIDED_VIDEO'}
    }
  });

  res.status(201).json({
    status:VerificationStatus.PENDING,
    message:'Level 2 identity documents submitted securely for manual review.'
  });
}));
app.post('/api/agent/verification/level-3',auth,allow(Role.AGENT),verificationUploadLimiter,privateUpload.fields([{name:'dealProofOne',maxCount:1},{name:'dealProofTwo',maxCount:1},{name:'landlordReference',maxCount:1},{name:'officePhoto',maxCount:1}]),asyncRoute(async(req,res)=>{
  const storageError=privateStorageConfigError();if(storageError)return res.status(503).json({error:storageError});
  const data=z.object({deals:z.array(z.object({title:z.string().trim().min(3).max(120),propertyLocation:z.string().trim().min(3).max(180),transactionDate:z.string().datetime().optional(),details:z.string().trim().max(1000).optional()})).length(2),landlordName:z.string().trim().min(3).max(120),landlordPhone:z.string().trim().min(8).max(24),landlordRelationship:z.string().trim().min(3).max(100),officeAddress:z.string().trim().min(5).max(250)}).parse({...req.body,deals:typeof req.body.deals==='string'?JSON.parse(req.body.deals):req.body.deals});
  const profile=await prisma.agentProfile.findUnique({where:{userId:req.user!.id},select:{id:true,level2Status:true,level3Status:true}});if(!profile)return res.status(404).json({error:'Agent profile not found.'});
  if(isReviewPending(profile.level3Status))return res.status(409).json({error:'Your Trusted Agent application is already awaiting administrator review.'});
  if(profile.level2Status!==VerificationStatus.APPROVED)return res.status(409).json({error:'Level 2 must be approved before applying for Trusted Agent status.'});
  const files=(req.files||{}) as Record<string,Express.Multer.File[]>;
  const required:[string,AgentDocumentType][]=[['dealProofOne',AgentDocumentType.DEAL_PROOF_ONE],['dealProofTwo',AgentDocumentType.DEAL_PROOF_TWO],['landlordReference',AgentDocumentType.LANDLORD_REFERENCE],['officePhoto',AgentDocumentType.OFFICE_PHOTO]];
  if(required.some(([field])=>!files[field]?.[0]))return res.status(400).json({error:'Upload proof for both previous deals, a landlord reference and a photo of your business office.'});
  if(required.some(([field])=>!validPrivateBuffer(files[field][0])))return res.status(400).json({error:'One or more Level 3 files do not match their declared file type.'});
  if(required.slice(0,3).some(([field])=>!['application/pdf','image/jpeg','image/png','image/webp'].includes(files[field][0].mimetype)))return res.status(400).json({error:'Deal proofs and landlord references must be PDFs or images.'});
  if(!['image/jpeg','image/png','image/webp'].includes(files.officePhoto[0].mimetype))return res.status(400).json({error:'Your business office photo must be a JPG, PNG or WEBP image.'});
  const saved=[] as Array<{type:AgentDocumentType;storageKey:string;checksum:string;file:Express.Multer.File}>;
  try{for(const [field,type] of required){const file=files[field][0];const stored=await savePrivateDocument(file);saved.push({...stored,type,file});}}
  catch(error){for(const x of saved)await deletePrivateDocument(AgentPrivateStorageProvider.CLOUDINARY_PRIVATE,x.storageKey).catch(()=>{});throw error;}
  try{await prisma.$transaction(async(tx)=>{
    // Keep prior evidence files and document records for the review history.
    const created=await Promise.all(saved.map(x=>tx.agentVerificationDocument.create({data:{profileId:profile.id,level:AgentVerificationLevel.LEVEL_3,type:x.type,status:AgentDocumentStatus.UPLOADED,storageProvider:AgentPrivateStorageProvider.CLOUDINARY_PRIVATE,storageKey:x.storageKey,originalName:path.basename(x.file.originalname).slice(0,180),mimeType:x.file.mimetype,sizeBytes:x.file.size,checksumSha256:x.checksum}})));
    // Append new evidence so earlier submissions remain available for audit and review.
    await tx.agentTrustEvidence.createMany({data:data.deals.map((d,i)=>({profileId:profile.id,type:AgentTrustEvidenceType.PREVIOUS_DEAL,title:d.title,propertyLocation:d.propertyLocation,details:d.details,transactionDate:d.transactionDate?new Date(d.transactionDate):undefined,documentId:created[i].id,updatedAt:new Date()}))});
    await tx.agentTrustEvidence.create({data:{profileId:profile.id,type:AgentTrustEvidenceType.LANDLORD_REFERENCE,title:'Landlord reference',contactName:data.landlordName,contactPhone:data.landlordPhone,relationship:data.landlordRelationship,documentId:created[2].id}});
    await tx.agentTrustEvidence.create({data:{profileId:profile.id,type:AgentTrustEvidenceType.OFFICE_ADDRESS,title:'Business office',propertyLocation:data.officeAddress,documentId:created[3].id}});
    await tx.agentProfile.update({where:{id:profile.id},data:{level3Status:VerificationStatus.PENDING,trustedAt:null,reviewNote:null,level3SubmittedAt:new Date()}});
  });}catch(error){for(const x of saved)await deletePrivateDocument(AgentPrivateStorageProvider.CLOUDINARY_PRIVATE,x.storageKey).catch(()=>{});throw error;}
  await prisma.auditLog.create({data:{actorId:req.user!.id,action:'AGENT_LEVEL_3_SUBMITTED',targetType:'AgentProfile',targetId:profile.id}});
  res.status(201).json({status:VerificationStatus.PENDING,message:'Trusted Agent evidence submitted for review. The gold badge appears only after approval.'});
}));
app.get('/api/agent/verification/documents/:id',auth,allow(Role.AGENT),asyncRoute(async(req,res)=>{
  const doc=await prisma.agentVerificationDocument.findFirst({where:{id:req.params.id,profile:{userId:req.user!.id}}});if(!doc)return res.status(404).json({error:'Document not found.'});
  let plain:Buffer;try{plain=decryptPrivateBuffer(await readPrivateDocument(doc.storageProvider,doc.storageKey));}catch{return res.status(404).json({error:'Private document unavailable.'});}
  if(doc.checksumSha256&&crypto.createHash('sha256').update(plain).digest('hex')!==doc.checksumSha256)return res.status(500).json({error:'The stored document failed its integrity check.'});res.setHeader('Content-Type',doc.mimeType);res.setHeader('Content-Disposition',`attachment; filename="${path.basename(doc.originalName).replace(/["\r\n]/g,'') }"`);res.setHeader('Cache-Control','no-store');res.send(plain);
}));
app.get('/api/admin/agent-verification',auth,allow(Role.ADMIN),requireAdminLevel(AdminLevel.ADMIN),asyncRoute(async(_req,res)=>{
  const rows=await prisma.agentProfile.findMany({where:{OR:[{level1Status:{in:[VerificationStatus.PENDING,VerificationStatus.UNDER_REVIEW]}},{level2Status:{in:[VerificationStatus.PENDING,VerificationStatus.UNDER_REVIEW]}},{level3Status:{in:[VerificationStatus.PENDING,VerificationStatus.UNDER_REVIEW]}}]},select:{id:true,level1Status:true,level2Status:true,level3Status:true,legalName:true,operatingState:true,operatingCity:true,profilePhotoUrl:true,bankAccountHolderName:true,isRegisteredCompany:true,guarantorName:true,guarantorPhone:true,guarantorRelationship:true,createdAt:true,user:{select:{id:true,name:true,email:true,phone:true}},documents:{select:{id:true,level:true,type:true,status:true,originalName:true,mimeType:true,sizeBytes:true,reviewNote:true,uploadedAt:true}},trustEvidence:true,reviews:{include:{reviewer:{select:{name:true}}},orderBy:{createdAt:'desc'}}},orderBy:{createdAt:'asc'}});
  res.json(rows.map(p=>({id:p.id,applicant:p.user,levels:{level1:p.level1Status,level2:p.level2Status,level3:p.level3Status},profile:{legalName:p.legalName,operatingState:p.operatingState,operatingCity:p.operatingCity,profilePhotoUrl:p.profilePhotoUrl,bankAccountHolderName:p.bankAccountHolderName,isRegisteredCompany:p.isRegisteredCompany,guarantorName:p.guarantorName,guarantorPhone:p.guarantorPhone,guarantorRelationship:p.guarantorRelationship},documents:p.documents.filter(d=>d.status!==AgentDocumentStatus.DRAFT),evidence:p.trustEvidence,reviews:p.reviews})));
}));
app.get('/api/admin/agent-verification/documents/:id',auth,allow(Role.ADMIN),requireAdminLevel(AdminLevel.ADMIN),asyncRoute(async(req,res)=>{
  const doc=await prisma.agentVerificationDocument.findUnique({where:{id:req.params.id}});if(!doc||doc.status===AgentDocumentStatus.DRAFT)return res.status(404).json({error:'Document not found.'});
  let plain:Buffer;try{plain=decryptPrivateBuffer(await readPrivateDocument(doc.storageProvider,doc.storageKey));}catch{return res.status(404).json({error:'Private document unavailable.'});}
  if(doc.checksumSha256&&crypto.createHash('sha256').update(plain).digest('hex')!==doc.checksumSha256)return res.status(500).json({error:'The stored document failed its integrity check.'});
  await prisma.auditLog.create({data:{actorId:req.user!.id,action:'PRIVATE_AGENT_DOCUMENT_ACCESSED',targetType:'AgentVerificationDocument',targetId:doc.id}});
  res.setHeader('Content-Type',doc.mimeType);res.setHeader('Content-Disposition',`attachment; filename="${path.basename(doc.originalName).replace(/["\r\n]/g,'')}"`);res.setHeader('Cache-Control','no-store');res.send(plain);
}));
app.post('/api/admin/agent-verification/:profileId/review',auth,allow(Role.ADMIN),requireAdminLevel(AdminLevel.ADMIN),asyncRoute(async(req,res)=>{
  const data=z.object({level:z.enum(['LEVEL_1','LEVEL_2','LEVEL_3']),decision:z.enum(['APPROVED','REJECTED','NEEDS_CHANGES','REVOKED']),note:z.string().trim().min(5).max(1000)}).parse(req.body);
  const profile=await prisma.agentProfile.findUnique({where:{id:req.params.profileId},select:{id:true,userId:true,level1Status:true,level2Status:true,level3Status:true}});if(!profile)return res.status(404).json({error:'Agent profile not found.'});
  const currentLevelStatus=data.level==='LEVEL_1'?profile.level1Status:data.level==='LEVEL_2'?profile.level2Status:profile.level3Status;
  if(data.decision==='REVOKED'&&currentLevelStatus!==VerificationStatus.APPROVED)return res.status(409).json({error:'Only an approved verification level can be revoked.'});
  if(data.decision!=='REVOKED'&&!isReviewPending(currentLevelStatus))return res.status(409).json({error:'This verification level is not awaiting review.'});
  if(data.level==='LEVEL_2'&&data.decision==='APPROVED'&&profile.level1Status!==VerificationStatus.APPROVED)return res.status(409).json({error:'Level 1 must remain approved before Level 2 can be approved.'});
  if(data.level==='LEVEL_3'&&data.decision==='APPROVED'&&profile.level2Status!==VerificationStatus.APPROVED)return res.status(409).json({error:'Level 2 must remain approved before Trusted Agent status can be approved.'});
  const status=data.decision==='APPROVED'?VerificationStatus.APPROVED:data.decision==='REVOKED'?VerificationStatus.REVOKED:data.decision==='REJECTED'?VerificationStatus.REJECTED:VerificationStatus.NOT_SUBMITTED;
  const profileUpdate:Prisma.AgentProfileUpdateInput={reviewNote:data.note,reviewedAt:new Date(),reviewedById:req.user!.id};
  if(data.level==='LEVEL_1')profileUpdate.level1Status=status;
  else if(data.level==='LEVEL_2')profileUpdate.level2Status=status;
  else profileUpdate.level3Status=status;
  if(data.level==='LEVEL_1'&&data.decision!=='APPROVED'){profileUpdate.level2Status=VerificationStatus.NOT_SUBMITTED;profileUpdate.level3Status=VerificationStatus.NOT_SUBMITTED;profileUpdate.verificationStatus=VerificationStatus.NOT_SUBMITTED;profileUpdate.trustedAt=null;}
  if(data.level==='LEVEL_2'){profileUpdate.verificationStatus=status;profileUpdate.level3Status=VerificationStatus.NOT_SUBMITTED;profileUpdate.trustedAt=null;}
  await prisma.$transaction(async(tx)=>{
    await tx.agentProfile.update({where:{id:profile.id},data:profileUpdate});
    if((data.level==='LEVEL_1'||data.level==='LEVEL_2')&&data.decision!=='APPROVED')await tx.property.updateMany({where:{ownerId:profile.userId,status:ListingStatus.PUBLISHED},data:{status:ListingStatus.PAUSED}});
    await tx.agentVerificationReview.create({data:{profileId:profile.id,reviewerId:req.user!.id,level:data.level as AgentVerificationLevel,decision:data.decision as AgentReviewDecision,note:data.note}});
    if(data.level==='LEVEL_2'&&data.decision==='APPROVED')await tx.agentVerificationDocument.updateMany({where:{profileId:profile.id,level:AgentVerificationLevel.LEVEL_2,status:AgentDocumentStatus.UPLOADED},data:{status:AgentDocumentStatus.APPROVED,reviewNote:data.note}});
    if(data.level==='LEVEL_2'&&(data.decision==='REJECTED'||data.decision==='NEEDS_CHANGES'))await tx.agentVerificationDocument.updateMany({where:{profileId:profile.id,level:AgentVerificationLevel.LEVEL_2,status:AgentDocumentStatus.UPLOADED},data:{status:data.decision==='REJECTED'?AgentDocumentStatus.REJECTED:AgentDocumentStatus.REUPLOAD_REQUIRED,reviewNote:data.note}});
    if(data.level==='LEVEL_3'&&data.decision==='APPROVED'){await tx.agentProfile.update({where:{id:profile.id},data:{trustedAt:new Date()}});await tx.agentVerificationDocument.updateMany({where:{profileId:profile.id,level:AgentVerificationLevel.LEVEL_3,status:AgentDocumentStatus.UPLOADED},data:{status:AgentDocumentStatus.APPROVED,reviewNote:data.note}});}
    if(data.level==='LEVEL_3'&&data.decision!=='APPROVED'){await tx.agentProfile.update({where:{id:profile.id},data:{trustedAt:null}});await tx.agentVerificationDocument.updateMany({where:{profileId:profile.id,level:AgentVerificationLevel.LEVEL_3,status:AgentDocumentStatus.UPLOADED},data:{status:data.decision==='REJECTED'?AgentDocumentStatus.REJECTED:AgentDocumentStatus.REUPLOAD_REQUIRED,reviewNote:data.note}});}
  });
  await prisma.auditLog.create({data:{actorId:req.user!.id,action:`AGENT_${data.level}_${data.decision}`,targetType:'AgentProfile',targetId:profile.id,metadata:{note:data.note}}});
  res.json({status,message:`${data.level.replace('_',' ')} review recorded.`});
}));
// -----------------------------------------------------------------------------------

app.post('/api/agent/verification',auth,allow(Role.AGENT),(_req,res)=>res.status(410).json({error:'The old single-certificate verification process is retired. Use the three-level Agent Verification Centre instead.'}));
app.get('/api/admin/verifications',auth,allow(Role.ADMIN),asyncRoute(async(_req,res)=>{
  const rows=await prisma.agentProfile.findMany({where:{verificationStatus:{in:[VerificationStatus.PENDING,VerificationStatus.UNDER_REVIEW]}},select:{id:true,agencyName:true,registrationNumber:true,verificationStatus:true,submittedAt:true,certificatePath:true,user:{select:{id:true,name:true,email:true,phone:true}}},orderBy:{submittedAt:'asc'}});
  res.json(rows.map(p=>({id:p.id,agencyName:p.agencyName,registrationNumber:p.registrationNumber,status:p.verificationStatus,submittedAt:p.submittedAt,applicant:p.user,documentAvailable:Boolean(p.certificatePath)})));
}));
app.get('/api/admin/verifications/:id/document',auth,allow(Role.ADMIN),requireAdminLevel(AdminLevel.ADMIN),asyncRoute(async(req,res)=>{
  const profile=await prisma.agentProfile.findUnique({where:{id:req.params.id},select:{certificatePath:true,certificateOriginalName:true}});
  if(!profile?.certificatePath)return res.status(404).json({error:'Verification document not found.'});
  const file=path.resolve(profile.certificatePath);
  if(!file.startsWith(uploadDir+path.sep)||!fs.existsSync(file))return res.status(404).json({error:'Verification document is unavailable.'});
  res.download(file,profile.certificateOriginalName||'agent-certificate');
}));
app.post('/api/admin/verifications/:id/review',auth,allow(Role.ADMIN),requireAdminLevel(AdminLevel.ADMIN),asyncRoute(async(req,res)=>{
  const data=z.object({decision:z.enum(['APPROVED','REJECTED']),note:z.string().trim().min(5).max(500)}).parse(req.body);
  const profile=await prisma.agentProfile.findUnique({where:{id:req.params.id}}); if(!profile)return res.status(404).json({error:'Application not found.'});
  const updated=await prisma.agentProfile.update({where:{id:profile.id},data:{verificationStatus:data.decision,reviewNote:data.note,reviewedAt:new Date(),reviewedById:req.user!.id}});
  await prisma.auditLog.create({data:{actorId:req.user!.id,action:`AGENT_VERIFICATION_${data.decision}`,targetType:'AgentProfile',targetId:profile.id,metadata:{note:data.note}}});
  res.json({status:updated.verificationStatus,note:updated.reviewNote});
}));

const propertySchema=z.object({title:z.string().trim().min(8).max(120),description:z.string().trim().min(30).max(5000),propertyType:z.enum(['HOUSE','APARTMENT','LAND','COMMERCIAL','OFFICE','SHOP','WAREHOUSE','FARM']),transactionType:z.enum(['SALE','RENT','SHORT_LET']),priceNaira:z.coerce.bigint().positive(),city:z.string().trim().min(2).max(80),state:z.string().trim().min(2).max(80),area:z.string().trim().max(100).optional(),address:z.string().trim().max(180).optional(),bedrooms:z.coerce.number().int().min(0).max(100).optional(),bathrooms:z.coerce.number().int().min(0).max(100).optional(),landSizeSqm:z.coerce.number().positive().optional(),coverImageUrl:z.string().url().optional(),images:z.array(z.string().url()).max(12).default([])});
app.get('/api/properties',asyncRoute(async(req,res)=>{
  const q=z.object({search:z.string().max(100).optional(),city:z.string().max(80).optional(),state:z.string().max(80).optional(),transactionType:z.enum(['SALE','RENT','SHORT_LET']).optional(),propertyType:z.enum(['HOUSE','APARTMENT','LAND','COMMERCIAL','OFFICE','SHOP','WAREHOUSE','FARM']).optional(),minPrice:z.coerce.bigint().nonnegative().optional(),maxPrice:z.coerce.bigint().positive().optional(),bedrooms:z.coerce.number().int().min(0).max(100).optional(),bathrooms:z.coerce.number().int().min(0).max(100).optional(),sort:z.enum(['newest','oldest','price_asc','price_desc']).default('newest'),take:z.coerce.number().int().min(1).max(40).default(12)}).refine(v=>v.minPrice===undefined||v.maxPrice===undefined||v.minPrice<=v.maxPrice,{message:'Minimum price cannot exceed maximum price.'}).parse(req.query);
  const where:Prisma.PropertyWhereInput={status:ListingStatus.PUBLISHED,deletedAt:null,...(q.city?{city:{contains:q.city,mode:'insensitive'}}:{}),...(q.state?{state:{contains:q.state,mode:'insensitive'}}:{}),...(q.transactionType?{transactionType:q.transactionType}:{}),...(q.propertyType?{propertyType:q.propertyType}:{}),...((q.minPrice!==undefined||q.maxPrice!==undefined)?{priceNaira:{...(q.minPrice!==undefined?{gte:q.minPrice}:{}),...(q.maxPrice!==undefined?{lte:q.maxPrice}:{})}}:{}),...(q.bedrooms!==undefined?{bedrooms:{gte:q.bedrooms}}:{}),...(q.bathrooms!==undefined?{bathrooms:{gte:q.bathrooms}}:{}),...(q.search?{OR:[{title:{contains:q.search,mode:'insensitive'}},{description:{contains:q.search,mode:'insensitive'}},{city:{contains:q.search,mode:'insensitive'}},{area:{contains:q.search,mode:'insensitive'}}]}:{})};
  const orderBy:Prisma.PropertyOrderByWithRelationInput[]=[{featured:'desc'},q.sort==='price_asc'?{priceNaira:'asc'}:q.sort==='price_desc'?{priceNaira:'desc'}:q.sort==='oldest'?{createdAt:'asc'}:{createdAt:'desc'}];
  const rows=await prisma.property.findMany({where,include:{owner:{select:{id:true,name:true,agentProfile:{select:{verificationStatus:true,agencyName:true,level2Status:true,level3Status:true,trustedAt:true}}}}},orderBy,take:q.take});
  res.json(rows.map(p=>({...p,priceNaira:p.priceNaira.toString()})));
}));
app.get('/api/properties/:id',asyncRoute(async(req,res)=>{const p=await prisma.property.findFirst({where:{id:req.params.id,status:ListingStatus.PUBLISHED,deletedAt:null},include:{owner:{select:{id:true,name:true,phone:true,agentProfile:{select:{verificationStatus:true,agencyName:true,level2Status:true,level3Status:true,trustedAt:true}}}}}});if(!p)return res.status(404).json({error:'Property not found.'});res.json({...p,priceNaira:p.priceNaira.toString()});}));
app.post('/api/properties',auth,allow(Role.AGENT),asyncRoute(async(req,res)=>{const profile=await prisma.agentProfile.findUnique({where:{userId:req.user!.id}});if(profile?.level2Status!==VerificationStatus.APPROVED)return res.status(403).json({error:'Level 2 identity verification must be approved before you can publish listings.'});const activeSubscription=await prisma.subscription.findFirst({where:{userId:req.user!.id,status:'ACTIVE',endsAt:{gt:new Date()}},orderBy:{endsAt:'desc'}});const listingLimit=activeSubscription?(activeSubscription.plan==='STARTER'?5:activeSubscription.plan==='GROWTH'?25:100):1;const currentCount=await prisma.property.count({where:{ownerId:req.user!.id,deletedAt:null,status:{notIn:[ListingStatus.SOLD,ListingStatus.RENTED,ListingStatus.REJECTED,ListingStatus.EXPIRED]}}});if(currentCount>=listingLimit)return res.status(403).json({error:`Your current plan allows ${listingLimit} active listing${listingLimit===1?'':'s'}. Upgrade your plan to add more.`});const data=propertySchema.parse(req.body);const p=await prisma.property.create({data:{...data,ownerId:req.user!.id,status:ListingStatus.PENDING_REVIEW}});await prisma.auditLog.create({data:{actorId:req.user!.id,action:'PROPERTY_CREATED',targetType:'Property',targetId:p.id}});res.status(201).json({...p,priceNaira:p.priceNaira.toString(),message:'Listing submitted for admin review. It will appear publicly after approval.'});}));
app.get('/api/agent/listings',auth,allow(Role.AGENT),asyncRoute(async(req,res)=>{const rows=await prisma.property.findMany({where:{ownerId:req.user!.id},orderBy:{createdAt:'desc'}});res.json(rows.map(p=>({...p,priceNaira:p.priceNaira.toString()})));}));
app.patch('/api/agent/listings/:id/status',auth,allow(Role.AGENT),asyncRoute(async(req,res)=>{const data=z.object({status:z.enum(['PUBLISHED','PAUSED','SOLD','RENTED','PENDING_REVIEW'])}).parse(req.body);const listing=await prisma.property.findFirst({where:{id:req.params.id,ownerId:req.user!.id}});if(!listing)return res.status(404).json({error:'Listing not found.'});if(listing.deletedAt)return res.status(409).json({error:'This property was removed by an administrator. Contact support if you believe this was a mistake.'});const relistRequest=data.status==='PENDING_REVIEW'&&(listing.status===ListingStatus.SOLD||listing.status===ListingStatus.RENTED);const allowed=(listing.status===ListingStatus.PUBLISHED&&(data.status==='PAUSED'||data.status==='SOLD'||data.status==='RENTED'))||(listing.status===ListingStatus.PAUSED&&data.status==='PUBLISHED')||relistRequest;if(!allowed)return res.status(409).json({error:'That listing status change is not allowed.'});if(data.status==='PUBLISHED'||relistRequest){const profile=await prisma.agentProfile.findUnique({where:{userId:req.user!.id}});if(profile?.level2Status!==VerificationStatus.APPROVED)return res.status(403).json({error:'Approved Level 2 identity verification is required to publish or relist a property.'});}const p=await prisma.property.update({where:{id:listing.id},data:{status:relistRequest?ListingStatus.PENDING_REVIEW:data.status}});await prisma.auditLog.create({data:{actorId:req.user!.id,action:relistRequest?'PROPERTY_RELIST_REQUESTED':`PROPERTY_STATUS_${data.status}`,targetType:'Property',targetId:listing.id,metadata:relistRequest?{reason:'Agent requested relisting after a cancelled deal; admin reapproval required.'}:undefined}});res.json({...p,priceNaira:p.priceNaira.toString(),message:relistRequest?'Relisting request sent to admin for approval.':''});}));

// Property images are public listing media; agent certificates remain private.
app.post('/api/agent/listings/:id/images',auth,allow(Role.AGENT),propertyImageUpload.array('images',12),asyncRoute(async(req,res)=>{
  const listing=await prisma.property.findFirst({where:{id:req.params.id,ownerId:req.user!.id}});
  if(!listing)return res.status(404).json({error:'Listing not found.'});
  if(listing.status!==ListingStatus.PENDING_REVIEW && listing.status!==ListingStatus.DRAFT) return res.status(409).json({error:'Photos can only be added before a listing is approved. Submit an update request to change a published listing.'});
  const files=(req.files||[]) as Express.Multer.File[];
  if(!files.length)return res.status(400).json({error:'Choose at least one image.'});
  if(!process.env.CLOUDINARY_CLOUD_NAME || !process.env.CLOUDINARY_API_KEY || !process.env.CLOUDINARY_API_SECRET) {
    return res.status(503).json({error:'Property image storage is not configured. Please contact support.'});
  }
  if(listing.images.length+files.length>12)return res.status(400).json({error:'A property can have a maximum of 12 images.'});
  for(const file of files){
    if(!validPropertyImageBuffer(file))return res.status(400).json({error:'One of the uploaded images does not match its file type.'});
  }

  const uploaded: {secure_url:string;public_id:string}[]=[];
  let databaseUpdated=false;
  try {
    for(const file of files) uploaded.push(await uploadPropertyImage(file.buffer));
    const urls=uploaded.map(image=>image.secure_url);
    const images=[...listing.images,...urls];
    const updated=await prisma.property.update({where:{id:listing.id},data:{images,coverImageUrl:listing.coverImageUrl||images[0]}});
    databaseUpdated=true;
    await prisma.auditLog.create({data:{actorId:req.user!.id,action:'PROPERTY_IMAGES_UPLOADED',targetType:'Property',targetId:listing.id,metadata:{count:files.length,storage:'cloudinary'}}});
    return res.status(201).json({images:updated.images,coverImageUrl:updated.coverImageUrl});
  } catch(error) {
    // If the database was not updated, remove any Cloudinary assets created by this request.
    if(!databaseUpdated) {
      await Promise.all(uploaded.map(image=>cloudinary.uploader.destroy(image.public_id).catch(()=>null)));
    }
    throw error;
  }
}));
app.get('/api/admin/listings/review',auth,allow(Role.ADMIN),asyncRoute(async(_req,res)=>{
  const rows=await prisma.property.findMany({where:{status:ListingStatus.PENDING_REVIEW},include:{owner:{select:{id:true,name:true,email:true,phone:true,agentProfile:{select:{verificationStatus:true,agencyName:true,level2Status:true,level3Status:true,trustedAt:true}}}}},orderBy:{createdAt:'asc'}});
  res.json(rows.map(p=>({...p,priceNaira:p.priceNaira.toString()})));
}));
app.post('/api/admin/listings/:id/review',auth,allow(Role.ADMIN),requireAdminLevel(AdminLevel.ADMIN),asyncRoute(async(req,res)=>{
  const data=z.object({decision:z.enum(['APPROVED','REJECTED']),note:z.string().trim().min(5).max(500)}).parse(req.body);
  const listing=await prisma.property.findUnique({where:{id:req.params.id}});
  if(!listing)return res.status(404).json({error:'Listing not found.'});
  if(listing.status!==ListingStatus.PENDING_REVIEW)return res.status(409).json({error:'This listing is no longer awaiting review.'});
  if(data.decision==='APPROVED'){const owner=await prisma.user.findUnique({where:{id:listing.ownerId},include:{agentProfile:true}});if(!owner||owner.accountStatus!==AgentAccountStatus.ACTIVE||owner.agentProfile?.level2Status!==VerificationStatus.APPROVED)return res.status(409).json({error:'This advertiser must have active account access and approved marketplace verification before a property can be published.'});}
  const updated=await prisma.property.update({where:{id:listing.id},data:{status:data.decision==='APPROVED'?ListingStatus.PUBLISHED:ListingStatus.REJECTED}});
  await prisma.auditLog.create({data:{actorId:req.user!.id,action:`PROPERTY_${data.decision}`,targetType:'Property',targetId:listing.id,metadata:{note:data.note}}});
  res.json({id:updated.id,status:updated.status,note:data.note});
}));

// Customer saved properties. Only published listings can be saved.
app.get('/api/customer/favorites',auth,allow(Role.CUSTOMER),asyncRoute(async(req,res)=>{
  const rows=await prisma.favorite.findMany({where:{userId:req.user!.id,property:{status:ListingStatus.PUBLISHED,deletedAt:null}},include:{property:{include:{owner:{select:{id:true,name:true,agentProfile:{select:{verificationStatus:true,agencyName:true,level2Status:true,level3Status:true,trustedAt:true}}}}}}},orderBy:{createdAt:'desc'}});
  res.json(rows.map(row=>({...row.property,priceNaira:row.property.priceNaira.toString(),savedAt:row.createdAt})));
}));
app.post('/api/customer/favorites/:propertyId',auth,allow(Role.CUSTOMER),asyncRoute(async(req,res)=>{
  const property=await prisma.property.findFirst({where:{id:req.params.propertyId,status:ListingStatus.PUBLISHED},select:{id:true}});
  if(!property)return res.status(404).json({error:'This property is not available to save.'});
  await prisma.favorite.upsert({where:{userId_propertyId:{userId:req.user!.id,propertyId:property.id}},create:{userId:req.user!.id,propertyId:property.id},update:{}});
  res.status(201).json({saved:true,propertyId:property.id});
}));
app.delete('/api/customer/favorites/:propertyId',auth,allow(Role.CUSTOMER),asyncRoute(async(req,res)=>{
  await prisma.favorite.deleteMany({where:{userId:req.user!.id,propertyId:req.params.propertyId}});
  res.json({saved:false,propertyId:req.params.propertyId});
}));

app.post('/api/properties/:id/enquiries',auth,allow(Role.CUSTOMER),asyncRoute(async(req,res)=>{const data=z.object({message:z.string().trim().min(10).max(1500)}).parse(req.body);const property=await prisma.property.findFirst({where:{id:req.params.id,status:ListingStatus.PUBLISHED,deletedAt:null}});if(!property)return res.status(404).json({error:'Property is no longer available.'});if(property.ownerId===req.user!.id)return res.status(400).json({error:'You cannot enquire about your own listing.'});const enquiry=await prisma.enquiry.create({data:{message:data.message,customerId:req.user!.id,propertyId:property.id}});res.status(201).json({id:enquiry.id,message:'Your enquiry has been sent.'});}));
app.get('/api/agent/enquiries',auth,allow(Role.AGENT),asyncRoute(async(req,res)=>{const rows=await prisma.enquiry.findMany({where:{property:{ownerId:req.user!.id}},include:{customer:{select:{name:true,email:true,phone:true}},property:{select:{id:true,title:true}}},orderBy:{createdAt:'desc'}});res.json(rows);}));


// -----------------------------------------------------------------------------
// Buyer/seller messaging. Messages are append-only; no edit/delete endpoint exists.
// Admin access is limited to reported conversations and is written to the audit log.
// -----------------------------------------------------------------------------
app.post('/api/conversations', auth, allow(Role.CUSTOMER), asyncRoute(async (req,res) => {
  const { propertyId } = z.object({ propertyId:z.string().min(1) }).parse(req.body);
  const property = await prisma.property.findFirst({ where:{ id:propertyId, status:ListingStatus.PUBLISHED, deletedAt:null } });
  if (!property) return res.status(404).json({error:'This property is no longer available.'});
  if (property.ownerId === req.user!.id) return res.status(400).json({error:'You cannot start a conversation about your own property.'});
  const conversation = await prisma.conversation.upsert({ where:{propertyId_buyerId:{propertyId,buyerId:req.user!.id}}, create:{propertyId,buyerId:req.user!.id,sellerId:property.ownerId}, update:{}, include:{property:{select:{id:true,title:true,coverImageUrl:true}},seller:{select:{id:true,name:true}}} });
  res.status(201).json(conversation);
}));
app.get('/api/conversations', auth, asyncRoute(async(req,res) => {
  const rows = await prisma.conversation.findMany({ where:{OR:[{buyerId:req.user!.id},{sellerId:req.user!.id}]}, include:{property:{select:{id:true,title:true,city:true,state:true,coverImageUrl:true}},buyer:{select:{id:true,name:true}},seller:{select:{id:true,name:true}},messages:{orderBy:{createdAt:'desc'},take:1}}, orderBy:{updatedAt:'desc'} });
  res.json(rows.map(c=>({...c,messages:c.messages.map(m=>({...m,body:m.body.slice(0,180)}))})));
}));
app.get('/api/conversations/:id/messages', auth, asyncRoute(async(req,res) => {
  const c = await prisma.conversation.findUnique({where:{id:req.params.id},select:{id:true,buyerId:true,sellerId:true}});
  if(!c)return res.status(404).json({error:'Conversation not found.'});
  if(c.buyerId!==req.user!.id && c.sellerId!==req.user!.id)return res.status(403).json({error:'You are not a participant in this conversation.'});
  const rows = await prisma.message.findMany({where:{conversationId:c.id},include:{sender:{select:{id:true,name:true,role:true}}},orderBy:{createdAt:'asc'},take:500});
  await prisma.message.updateMany({where:{conversationId:c.id,senderId:{not:req.user!.id},readAt:null},data:{readAt:new Date()}});
  res.json(rows);
}));
app.post('/api/conversations/:id/messages', auth, asyncRoute(async(req,res) => {
  const {body} = z.object({body:z.string().trim().min(1).max(4000)}).parse(req.body);
  const c = await prisma.conversation.findUnique({where:{id:req.params.id}});
  if(!c)return res.status(404).json({error:'Conversation not found.'});
  if(c.buyerId!==req.user!.id && c.sellerId!==req.user!.id)return res.status(403).json({error:'You are not a participant in this conversation.'});
  const [message] = await prisma.$transaction([
    prisma.message.create({data:{conversationId:c.id,senderId:req.user!.id,body},include:{sender:{select:{id:true,name:true,role:true}}}}),
    prisma.conversation.update({where:{id:c.id},data:{updatedAt:new Date()}})
  ]);
  res.status(201).json(message);
}));
app.post('/api/conversations/:id/report', auth, asyncRoute(async(req,res) => {
  const data=z.object({reason:z.string().trim().min(3).max(120),details:z.string().trim().max(2000).optional()}).parse(req.body);
  const c=await prisma.conversation.findUnique({where:{id:req.params.id}});
  if(!c)return res.status(404).json({error:'Conversation not found.'});
  if(c.buyerId!==req.user!.id && c.sellerId!==req.user!.id)return res.status(403).json({error:'Only participants can report this conversation.'});
  const report=await prisma.report.create({data:{reporterId:req.user!.id,targetType:ReportTargetType.CONVERSATION,targetId:c.id,conversationId:c.id,reason:data.reason,details:data.details}});
  await prisma.auditLog.create({data:{actorId:req.user!.id,action:'CONVERSATION_REPORTED',targetType:'Conversation',targetId:c.id,metadata:{reportId:report.id}}});
  const seller=await prisma.user.findFirst({where:{id:c.sellerId,role:Role.AGENT},select:{id:true,accountStatus:true}});
  if(seller&&seller.accountStatus===AgentAccountStatus.ACTIVE){
    const [ownedProperties,conversations]=await Promise.all([prisma.property.findMany({where:{ownerId:seller.id},select:{id:true}}),prisma.conversation.findMany({where:{sellerId:seller.id},select:{id:true}})]);
    const reportTargets:Prisma.ReportWhereInput[]=[{targetType:ReportTargetType.AGENT,targetId:seller.id},{targetType:ReportTargetType.USER,targetId:seller.id},...(ownedProperties.length?[{targetType:ReportTargetType.PROPERTY,targetId:{in:ownedProperties.map(p=>p.id)}}]:[]),...(conversations.length?[{targetType:ReportTargetType.CONVERSATION,targetId:{in:conversations.map(x=>x.id)}}]:[])];
    const reporters=await prisma.report.findMany({where:{status:{in:[ReportStatus.OPEN,ReportStatus.UNDER_REVIEW]},OR:reportTargets},distinct:['reporterId'],select:{reporterId:true}});
    if(reporters.filter(x=>x.reporterId!==seller.id).length>=2){
      await prisma.$transaction([prisma.user.update({where:{id:seller.id},data:{accountStatus:AgentAccountStatus.SUSPENDED,suspendedAt:new Date(),suspensionReason:'Automatically suspended after reports from at least two distinct clients. Pending administrator investigation.'}}),prisma.property.updateMany({where:{ownerId:seller.id,status:ListingStatus.PUBLISHED},data:{status:ListingStatus.PAUSED}})]);
      await prisma.auditLog.create({data:{action:'AGENT_AUTO_SUSPENDED_AFTER_CLIENT_REPORTS',targetType:'User',targetId:seller.id,metadata:{distinctClientReports:reporters.length,triggeringReportId:report.id}}});
    }
  }
  res.status(201).json({id:report.id,status:report.status,message:'Report submitted. The conversation record has been preserved for review.'});
}));

// -----------------------------------------------------------------------------
// Expanded administration. Destructive property actions are soft deletes.
// -----------------------------------------------------------------------------
app.get('/api/admin/agents',auth,allow(Role.ADMIN),asyncRoute(async(req,res)=>{
  const q=String(req.query.q||'').trim();
  const rows=await prisma.user.findMany({where:{role:Role.AGENT,...(q?{OR:[{name:{contains:q,mode:'insensitive'}},{email:{contains:q,mode:'insensitive'}},{phone:{contains:q,mode:'insensitive'}},{agentProfile:{agencyName:{contains:q,mode:'insensitive'}}}]}:{})},include:{agentProfile:{select:{id:true,agencyName:true,registrationNumber:true,level1Status:true,level2Status:true,level3Status:true,trustedAt:true,reviewNote:true,submittedAt:true,reviewedAt:true}},_count:{select:{listings:true}}},orderBy:{createdAt:'desc'},take:200});
  res.json(rows.map(u=>({id:u.id,name:u.name,email:u.email,phone:u.phone,createdAt:u.createdAt,accountStatus:u.accountStatus,suspensionReason:u.suspensionReason,adminLevel:u.adminLevel,propertyCount:u._count.listings,agentProfile:u.agentProfile?{id:u.agentProfile.id,agencyName:u.agentProfile.agencyName,registrationNumber:u.agentProfile.registrationNumber,verificationStatus:u.agentProfile.level2Status===VerificationStatus.APPROVED?VerificationStatus.APPROVED:(u.agentProfile.level1Status===VerificationStatus.REVOKED||u.agentProfile.level2Status===VerificationStatus.REVOKED)?VerificationStatus.REVOKED:(u.agentProfile.level1Status===VerificationStatus.REJECTED||u.agentProfile.level2Status===VerificationStatus.REJECTED)?VerificationStatus.REJECTED:(isReviewPending(u.agentProfile.level1Status)||isReviewPending(u.agentProfile.level2Status))?VerificationStatus.PENDING:VerificationStatus.NOT_SUBMITTED,reviewNote:u.agentProfile.reviewNote,submittedAt:u.agentProfile.submittedAt,reviewedAt:u.agentProfile.reviewedAt,level1Status:u.agentProfile.level1Status,level2Status:u.agentProfile.level2Status,level3Status:u.agentProfile.level3Status,trustedAt:u.agentProfile.trustedAt}:null})));
}));
app.post('/api/admin/agents/:id/revoke',auth,allow(Role.ADMIN),requireAdminLevel(AdminLevel.ADMIN),asyncRoute(async(req,res)=>{
  const {reason}=z.object({reason:z.string().trim().min(5).max(500)}).parse(req.body);
  const profile=await prisma.agentProfile.findUnique({where:{userId:req.params.id},select:{id:true,level2Status:true}});if(!profile)return res.status(404).json({error:'Agent profile not found.'});
  if(profile.level2Status!==VerificationStatus.APPROVED)return res.status(409).json({error:'Only an approved Level 2 verification can be revoked.'});
  const updated=await prisma.agentProfile.update({where:{id:profile.id},data:{verificationStatus:VerificationStatus.REVOKED,level2Status:VerificationStatus.REVOKED,level3Status:VerificationStatus.REVOKED,trustedAt:null,reviewNote:reason,reviewedAt:new Date(),reviewedById:req.user!.id}});
  await prisma.agentVerificationReview.createMany({data:[{profileId:profile.id,reviewerId:req.user!.id,level:AgentVerificationLevel.LEVEL_2,decision:AgentReviewDecision.REVOKED,note:reason},{profileId:profile.id,reviewerId:req.user!.id,level:AgentVerificationLevel.LEVEL_3,decision:AgentReviewDecision.REVOKED,note:reason}]});
  await prisma.property.updateMany({where:{ownerId:req.params.id,status:ListingStatus.PUBLISHED},data:{status:ListingStatus.PAUSED}});
  await prisma.auditLog.create({data:{actorId:req.user!.id,action:'AGENT_VERIFICATION_REVOKED',targetType:'AgentProfile',targetId:profile.id,metadata:{reason}}});
  res.json({status:updated.verificationStatus,message:'Level 2 and Trusted Agent status revoked. Listings have been paused; the agent must resubmit Level 2 for review.'});
}));
app.post('/api/admin/agents/:id/restore-verification',auth,allow(Role.ADMIN),requireAdminLevel(AdminLevel.ADMIN),asyncRoute(async(req,res)=>{
  const {reason}=z.object({reason:z.string().trim().min(5).max(500)}).parse(req.body);
  const profile=await prisma.agentProfile.findUnique({where:{userId:req.params.id},select:{id:true,level1Status:true,level2Status:true,level2SubmittedAt:true}});if(!profile)return res.status(404).json({error:'Agent profile not found.'});
  if(profile.level1Status!==VerificationStatus.APPROVED)return res.status(409).json({error:'Level 1 must be approved before Level 2 verification can be restored.'});
  if(profile.level2Status!==VerificationStatus.REVOKED&&profile.level2Status!==VerificationStatus.REJECTED)return res.status(409).json({error:'Level 2 verification is not in a revoked or rejected state.'});
  const approvedIdentityDocs=await prisma.agentVerificationDocument.count({where:{profileId:profile.id,level:AgentVerificationLevel.LEVEL_2,type:{in:[AgentDocumentType.NIN_DOCUMENT,AgentDocumentType.VIDEO_SELFIE,AgentDocumentType.ADDRESS_PROOF]},status:AgentDocumentStatus.APPROVED,uploadedAt:{gte:profile.level2SubmittedAt||new Date(0)}}});
  if(approvedIdentityDocs<3)return res.status(409).json({error:'The required Level 2 identity documents are not all approved. Submit a fresh Level 2 application instead.'});
  const updated=await prisma.agentProfile.update({where:{id:profile.id},data:{verificationStatus:VerificationStatus.APPROVED,level2Status:VerificationStatus.APPROVED,level3Status:VerificationStatus.NOT_SUBMITTED,trustedAt:null,reviewNote:reason,reviewedAt:new Date(),reviewedById:req.user!.id}});
  await prisma.agentVerificationReview.create({data:{profileId:profile.id,reviewerId:req.user!.id,level:AgentVerificationLevel.LEVEL_2,decision:AgentReviewDecision.APPROVED,note:`Administrator restored Level 2 verification: ${reason}`}});
  await prisma.auditLog.create({data:{actorId:req.user!.id,action:'AGENT_VERIFICATION_RESTORED',targetType:'AgentProfile',targetId:profile.id,metadata:{reason}}});res.json({status:updated.verificationStatus,message:'Level 2 marketplace verification restored by an administrator. Trusted Agent status still requires separate Level 3 approval.'});
}));
app.post('/api/admin/agents/:id/suspend',auth,allow(Role.ADMIN),requireAdminLevel(AdminLevel.ADMIN),asyncRoute(async(req,res)=>{
  const {reason}=z.object({reason:z.string().trim().min(5).max(500)}).parse(req.body);
  const user=await prisma.user.findFirst({where:{id:req.params.id,role:Role.AGENT}});if(!user)return res.status(404).json({error:'Agent account not found.'});
  await prisma.user.update({where:{id:user.id},data:{accountStatus:AgentAccountStatus.SUSPENDED,suspendedAt:new Date(),suspensionReason:reason}});
  await prisma.property.updateMany({where:{ownerId:user.id,status:ListingStatus.PUBLISHED},data:{status:ListingStatus.PAUSED}});
  await prisma.auditLog.create({data:{actorId:req.user!.id,action:'AGENT_ACCOUNT_SUSPENDED',targetType:'User',targetId:user.id,metadata:{reason}}});res.json({status:'SUSPENDED'});
}));
app.post('/api/admin/agents/:id/activate',auth,allow(Role.ADMIN),requireAdminLevel(AdminLevel.ADMIN),asyncRoute(async(req,res)=>{
  const user=await prisma.user.findFirst({where:{id:req.params.id,role:Role.AGENT}});if(!user)return res.status(404).json({error:'Agent account not found.'});
  await prisma.user.update({where:{id:user.id},data:{accountStatus:AgentAccountStatus.ACTIVE,suspendedAt:null,suspensionReason:null}});
  await prisma.auditLog.create({data:{actorId:req.user!.id,action:'AGENT_ACCOUNT_REACTIVATED',targetType:'User',targetId:user.id}});res.json({status:'ACTIVE'});
}));
app.get('/api/admin/properties',auth,allow(Role.ADMIN),asyncRoute(async(req,res)=>{
  const q=String(req.query.q||'').trim();const status=String(req.query.status||'');
  const rows=await prisma.property.findMany({where:{...(status&&Object.values(ListingStatus).includes(status as ListingStatus)?{status:status as ListingStatus}:{}),...(q?{OR:[{title:{contains:q,mode:'insensitive'}},{city:{contains:q,mode:'insensitive'}},{state:{contains:q,mode:'insensitive'}},{owner:{name:{contains:q,mode:'insensitive'}}}]}:{})},include:{owner:{select:{id:true,name:true,email:true,phone:true}}},orderBy:{createdAt:'desc'},take:300});
  res.json(rows.map(p=>({...p,priceNaira:p.priceNaira.toString()})));
}));
app.delete('/api/admin/properties/:id',auth,allow(Role.ADMIN),requireAdminLevel(AdminLevel.ADMIN),asyncRoute(async(req,res)=>{
  const {reason}=z.object({reason:z.string().trim().min(5).max(500)}).parse(req.body);
  const p=await prisma.property.findUnique({where:{id:req.params.id}});if(!p)return res.status(404).json({error:'Property not found.'});if(p.deletedAt)return res.status(409).json({error:'Property is already removed.'});
  await prisma.property.update({where:{id:p.id},data:{deletedAt:new Date(),deletedById:req.user!.id,deletionReason:reason,status:ListingStatus.PAUSED}});
  await prisma.auditLog.create({data:{actorId:req.user!.id,action:'PROPERTY_SOFT_DELETED',targetType:'Property',targetId:p.id,metadata:{reason}}});res.json({removed:true,message:'Property removed from public view. Related messages and audit records were preserved.'});
}));
app.post('/api/admin/properties/:id/restore',auth,allow(Role.ADMIN),requireAdminLevel(AdminLevel.ADMIN),asyncRoute(async(req,res)=>{
  const {status}=z.object({status:z.enum(['PENDING_REVIEW','PAUSED'])}).parse(req.body);
  const p=await prisma.property.findUnique({where:{id:req.params.id}});if(!p)return res.status(404).json({error:'Property not found.'});
  await prisma.property.update({where:{id:p.id},data:{deletedAt:null,deletedById:null,deletionReason:null,status}});
  await prisma.auditLog.create({data:{actorId:req.user!.id,action:'PROPERTY_RESTORED',targetType:'Property',targetId:p.id,metadata:{status}}});res.json({restored:true,status});
}));
app.get('/api/admin/reports',auth,allow(Role.ADMIN),asyncRoute(async(_req,res)=>{
  const rows=await prisma.report.findMany({include:{reporter:{select:{id:true,name:true,email:true}},assignedAdmin:{select:{id:true,name:true}},conversation:{select:{id:true,property:{select:{title:true}},buyer:{select:{name:true}},seller:{select:{name:true}}}}},orderBy:{createdAt:'desc'},take:200});res.json(rows);
}));
app.patch('/api/admin/reports/:id',auth,allow(Role.ADMIN),requireAdminLevel(AdminLevel.SUPPORT_ADMIN),asyncRoute(async(req,res)=>{
  const data=z.object({status:z.nativeEnum(ReportStatus),note:z.string().trim().min(5).max(1000)}).parse(req.body);
  const report=await prisma.report.update({where:{id:req.params.id},data:{status:data.status,resolutionNote:data.note,assignedAdminId:req.user!.id}});
  await prisma.auditLog.create({data:{actorId:req.user!.id,action:'REPORT_UPDATED',targetType:'Report',targetId:report.id,metadata:{status:data.status,note:data.note}}});res.json(report);
}));
app.post('/api/admin/reports/:id/conversation/access',auth,allow(Role.ADMIN),requireAdminLevel(AdminLevel.ADMIN),asyncRoute(async(req,res)=>{
  const {reason}=z.object({reason:z.string().trim().min(10).max(500)}).parse(req.body);
  const report=await prisma.report.findUnique({where:{id:req.params.id},include:{conversation:{include:{property:{select:{id:true,title:true}},buyer:{select:{id:true,name:true,email:true}},seller:{select:{id:true,name:true,email:true}}}}}});
  if(!report||report.targetType!==ReportTargetType.CONVERSATION||!report.conversation)return res.status(404).json({error:'Reported conversation not found.'});
  await prisma.auditLog.create({data:{actorId:req.user!.id,action:'ADMIN_ACCESSED_REPORTED_CONVERSATION',targetType:'Conversation',targetId:report.conversation.id,metadata:{reportId:report.id,reason}}});
  const messages=await prisma.message.findMany({where:{conversationId:report.conversation.id},include:{sender:{select:{id:true,name:true,email:true}}},orderBy:{createdAt:'asc'},take:1000});res.json({conversation:report.conversation,messages});
}));
app.get('/api/admin/audit-logs',auth,allow(Role.ADMIN),requireAdminLevel(AdminLevel.ADMIN),asyncRoute(async(_req,res)=>{
  const rows=await prisma.auditLog.findMany({orderBy:{createdAt:'desc'},take:300});
  res.json(rows);
}));

app.post('/api/reports',auth,asyncRoute(async(req,res)=>{
  const data=z.object({targetType:z.enum(['PROPERTY','AGENT','USER']),targetId:z.string().min(1),reason:z.string().trim().min(3).max(120),details:z.string().trim().max(2000).optional()}).parse(req.body);
  if(data.targetType==='PROPERTY'&&!await prisma.property.findUnique({where:{id:data.targetId},select:{id:true}}))return res.status(404).json({error:'Property not found.'});
  if(data.targetType!=='PROPERTY'&&!await prisma.user.findUnique({where:{id:data.targetId},select:{id:true}}))return res.status(404).json({error:'Account not found.'});
  const report=await prisma.report.create({data:{reporterId:req.user!.id,targetType:data.targetType,targetId:data.targetId,reason:data.reason,details:data.details}});
  await prisma.auditLog.create({data:{actorId:req.user!.id,action:'USER_REPORT_SUBMITTED',targetType:data.targetType,targetId:data.targetId,metadata:{reportId:report.id}}});
  let reportedAgentId:string|null=null;
  if(data.targetType==='AGENT'){
    const target=await prisma.user.findFirst({where:{id:data.targetId,role:Role.AGENT},select:{id:true}});
    reportedAgentId=target?.id||null;
  }else if(data.targetType==='USER'){
    const target=await prisma.user.findFirst({where:{id:data.targetId,role:Role.AGENT},select:{id:true}});
    reportedAgentId=target?.id||null;
  }else if(data.targetType==='PROPERTY'){
    const property=await prisma.property.findUnique({where:{id:data.targetId},select:{ownerId:true,owner:{select:{role:true}}}});
    if(property?.owner.role===Role.AGENT)reportedAgentId=property.ownerId;
  }
  if(reportedAgentId){
    const target=await prisma.user.findFirst({where:{id:reportedAgentId,role:Role.AGENT},select:{id:true,accountStatus:true}});
    if(target&&target.accountStatus===AgentAccountStatus.ACTIVE){
      const ownedProperties=await prisma.property.findMany({where:{ownerId:target.id},select:{id:true}});
      const targets:Prisma.ReportWhereInput[]=[{targetType:ReportTargetType.AGENT,targetId:target.id},{targetType:ReportTargetType.USER,targetId:target.id},...(ownedProperties.length?[{targetType:ReportTargetType.PROPERTY,targetId:{in:ownedProperties.map(p=>p.id)}}]:[])];
      const uniqueReporters=await prisma.report.findMany({where:{status:{in:[ReportStatus.OPEN,ReportStatus.UNDER_REVIEW]},OR:targets},distinct:['reporterId'],select:{reporterId:true}});
      if(uniqueReporters.filter(x=>x.reporterId!==target.id).length>=2){
        await prisma.$transaction([prisma.user.update({where:{id:target.id},data:{accountStatus:AgentAccountStatus.SUSPENDED,suspendedAt:new Date(),suspensionReason:'Automatically suspended after reports from at least two distinct clients. Pending administrator investigation.'}}),prisma.property.updateMany({where:{ownerId:target.id,status:ListingStatus.PUBLISHED},data:{status:ListingStatus.PAUSED}})]);
        await prisma.auditLog.create({data:{action:'AGENT_AUTO_SUSPENDED_AFTER_CLIENT_REPORTS',targetType:'User',targetId:target.id,metadata:{distinctClientReports:uniqueReporters.length,triggeringReportId:report.id}}});
      }
    }
  }
  res.status(201).json({id:report.id,status:report.status});
}));
app.get('/api/admin/admins',auth,allow(Role.ADMIN),requireAdminLevel(AdminLevel.SUPER_ADMIN),asyncRoute(async(_req,res)=>{
 const rows=await prisma.user.findMany({where:{role:Role.ADMIN},select:{id:true,name:true,email:true,adminLevel:true,createdAt:true,accountStatus:true},orderBy:{createdAt:'asc'}});res.json(rows);
}));
app.patch('/api/admin/admins/:id/level',auth,allow(Role.ADMIN),requireAdminLevel(AdminLevel.SUPER_ADMIN),asyncRoute(async(req,res)=>{
 const {level}=z.object({level:z.nativeEnum(AdminLevel)}).parse(req.body);if(req.params.id===req.user!.id&&level!==AdminLevel.SUPER_ADMIN)return res.status(400).json({error:'You cannot remove your own Super Admin access.'});
 const target=await prisma.user.findFirst({where:{id:req.params.id,role:Role.ADMIN}});if(!target)return res.status(404).json({error:'Administrator not found.'});
 const updated=await prisma.user.update({where:{id:target.id},data:{adminLevel:level}});await prisma.auditLog.create({data:{actorId:req.user!.id,action:'ADMIN_LEVEL_CHANGED',targetType:'User',targetId:target.id,metadata:{level}}});res.json({id:updated.id,adminLevel:updated.adminLevel});
}));

// Admin overview metrics. Counts are aggregate-only; no private applicant documents are exposed.
app.get('/api/admin/analytics',auth,allow(Role.ADMIN),asyncRoute(async(_req,res)=>{
  const [users,agents,pendingAgents,published,pendingListings,enquiries,favorites]=await Promise.all([
    prisma.user.count(), prisma.user.count({where:{role:Role.AGENT}}),
    prisma.agentProfile.count({where:{OR:[{level1Status:{in:[VerificationStatus.PENDING,VerificationStatus.UNDER_REVIEW]}},{level2Status:{in:[VerificationStatus.PENDING,VerificationStatus.UNDER_REVIEW]}},{level3Status:{in:[VerificationStatus.PENDING,VerificationStatus.UNDER_REVIEW]}}]}}),
    prisma.property.count({where:{status:ListingStatus.PUBLISHED}}),
    prisma.property.count({where:{status:ListingStatus.PENDING_REVIEW}}),
    prisma.enquiry.count(), prisma.favorite.count()
  ]);
  res.json({users,agents,pendingAgents,publishedListings:published,pendingListings,enquiries,favorites});
}));

// Subscription billing uses Paystack hosted checkout. The platform never collects rent or sale deposits.
const plans = {
  STARTER:{name:'Starter',amountNaira:5000,durationDays:30,listingLimit:5,featuredSlots:0},
  GROWTH:{name:'Growth',amountNaira:15000,durationDays:30,listingLimit:25,featuredSlots:2},
  PREMIUM:{name:'Premium',amountNaira:35000,durationDays:30,listingLimit:100,featuredSlots:10}
} as const;
app.get('/api/agent/billing/plans',auth,allow(Role.AGENT),(_req,res)=>res.json(Object.entries(plans).map(([id,p])=>({id,...p,currency:'NGN'}))));
app.get('/api/agent/billing/current',auth,allow(Role.AGENT),asyncRoute(async(req,res)=>{
  const subscription=await prisma.subscription.findFirst({where:{userId:req.user!.id,status:'ACTIVE',endsAt:{gt:new Date()}},orderBy:{endsAt:'desc'}});
  res.json({subscription});
}));
app.post('/api/agent/billing/checkout',auth,allow(Role.AGENT),asyncRoute(async(req,res)=>{
  const key=process.env.PAYSTACK_SECRET_KEY;
  if(!key)return res.status(503).json({error:'Online payments are not configured yet. Add PAYSTACK_SECRET_KEY to the server environment.'});
  const {plan}=z.object({plan:z.enum(['STARTER','GROWTH','PREMIUM'])}).parse(req.body);
  const selected=plans[plan];
  const user=await prisma.user.findUnique({where:{id:req.user!.id},select:{email:true}});
  if(!user)return res.status(404).json({error:'Account not found.'});
  const reference=`pc_${crypto.randomUUID().replaceAll('-','')}`;
  const amountKobo=BigInt(selected.amountNaira)*100n;
  const pending=await prisma.subscription.create({data:{userId:req.user!.id,plan,status:'PENDING'}});
  await prisma.payment.create({data:{userId:req.user!.id,subscriptionId:pending.id,reference,amountKobo}});
  const response=await fetch('https://api.paystack.co/transaction/initialize',{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:JSON.stringify({email:user.email,amount:Number(amountKobo),reference,callback_url:process.env.PAYSTACK_CALLBACK_URL||`${ORIGIN}/?billing=return` ,metadata:{userId:req.user!.id,subscriptionId:pending.id,plan}})});
  const result=await response.json() as {status?:boolean;message?:string;data?:{authorization_url?:string;reference?:string}};
  if(!response.ok||!result.status||!result.data?.authorization_url){await prisma.payment.update({where:{reference},data:{status:'FAILED'}});return res.status(502).json({error:result.message||'Payment provider could not start checkout.'});}
  res.status(201).json({authorizationUrl:result.data.authorization_url,reference});
}));
app.get('/api/agent/billing/verify/:reference',auth,allow(Role.AGENT),asyncRoute(async(req,res)=>{
  const key=process.env.PAYSTACK_SECRET_KEY;
  if(!key)return res.status(503).json({error:'Online payments are not configured.'});
  const payment=await prisma.payment.findFirst({where:{reference:req.params.reference,userId:req.user!.id},include:{subscription:true}});
  if(!payment)return res.status(404).json({error:'Payment reference not found.'});
  if(payment.status==='SUCCESS')return res.json({verified:true,status:'SUCCESS'});
  const response=await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(payment.reference)}`,{headers:{Authorization:`Bearer ${key}`}});
  const result=await response.json() as {status?:boolean;message?:string;data?:{status?:string;amount?:number;currency?:string;reference?:string;paid_at?:string}};
  const paid=result.data?.status==='success' && result.data.reference===payment.reference && BigInt(result.data.amount||0)===payment.amountKobo && result.data.currency==='NGN';
  if(!response.ok||!result.status)return res.status(502).json({error:result.message||'Could not verify payment with the provider.'});
  if(!paid){await prisma.payment.update({where:{id:payment.id},data:{status:'FAILED'}});return res.status(402).json({verified:false,error:'Payment has not been confirmed. If you were charged, contact support with your reference.'});}
  const now=new Date();
  await prisma.$transaction([
    prisma.payment.update({where:{id:payment.id},data:{status:'SUCCESS',paidAt:result.data?.paid_at?new Date(result.data.paid_at):now}}),
    prisma.subscription.update({where:{id:payment.subscriptionId!},data:{status:'ACTIVE',startsAt:now,endsAt:new Date(now.getTime()+30*86400000)}})
  ]);
  await prisma.auditLog.create({data:{actorId:req.user!.id,action:'SUBSCRIPTION_PAYMENT_CONFIRMED',targetType:'Subscription',targetId:payment.subscriptionId!,metadata:{reference:payment.reference,amountKobo:payment.amountKobo.toString()}}});
  res.json({verified:true,status:'SUCCESS',plan:payment.subscription!.plan});
}));

app.use((err:unknown,_req:Request,res:Response,_next:NextFunction)=>{
  if(err instanceof z.ZodError)return res.status(400).json({error:'Please check the information you entered.',details:err.issues.map(i=>({field:i.path.join('.'),message:i.message}))});
  if(err instanceof multer.MulterError)return res.status(400).json({error:err.code==='LIMIT_FILE_SIZE'?'File exceeds the allowed upload size.':'Upload could not be processed.'});
  if(err instanceof Error && (err.message.includes('Only PDF') || err.message.includes('Property images')))return res.status(400).json({error:err.message});
  console.error(err);res.status(500).json({error:'Something went wrong. Please try again.'});
});
app.listen(PORT,()=>console.log(`Sham Haven API running at http://localhost:${PORT}`));
