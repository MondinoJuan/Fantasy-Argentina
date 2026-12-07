import { Participant } from '../Participant/participant.entity.js';
import { Request, Response, NextFunction } from 'express';
import { User } from './user.entity.js';
import { orm } from '../../shared/db/orm.js';
import { USER_TYPES, isEnumValue } from '../../shared/domain-enums.js';
import { hashPassword, isPasswordHashed } from '../../shared/security/password.js';
import { AccessError, profileUpdate } from '../../shared/security/game-access.js';
import { createHash, timingSafeEqual } from 'node:crypto';

const MAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Server-side validation; `partial` only checks the fields present (profile edits). */
function validateUserInput(input: Record<string, any>, partial: boolean): string | null {
  if (!partial || input.username !== undefined) {
    if (typeof input.username !== 'string' || input.username.trim().length < 3 || input.username.trim().length > 50) return 'El usuario debe tener entre 3 y 50 caracteres.';
    input.username = input.username.trim();
  }
  if (!partial || input.mail !== undefined) {
    if (typeof input.mail !== 'string' || input.mail.length > 254 || !MAIL_PATTERN.test(input.mail)) return 'Ingresá un email válido.';
  }
  if (!partial || input.password !== undefined) {
    if (typeof input.password !== 'string' || input.password.length < 4 || input.password.length > 200) return 'La contraseña debe tener entre 4 y 200 caracteres.';
  }
  return null;
}

function isDuplicateMail(error: any) {
  return error?.code === 'ER_DUP_ENTRY' || error?.name === 'UniqueConstraintViolationException';
}

/** Constant-time comparison: the response time does not reveal how many characters matched. */
function sameSecret(provided: string, expected: string) {
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

const em = orm.em;

function parseId(idParam: string | string[] | undefined) {
  const rawId = Array.isArray(idParam) ? idParam[0] : idParam;
  return Number.parseInt(rawId ?? '', 10);
}

function sanitizeUserInput(req: Request, res: Response, next: NextFunction) {
  if (!req.body || typeof req.body !== 'object') return res.status(400).json({ message: 'Enviá los datos en formato JSON.' });
  const normalizedMail = typeof req.body.mail === 'string' ? req.body.mail.trim().toLowerCase() : req.body.mail;
  req.body.sanitizeUserInput = {
        username: req.body.username,
        password: req.body.password,
        mail: normalizedMail,
        type: req.body.type,
        superadminCode: req.body.superadminCode,
    };

  Object.keys(req.body.sanitizeUserInput).forEach((key) => {
    if (req.body.sanitizeUserInput[key] === undefined) {
      delete req.body.sanitizeUserInput[key];
    }
  });
  next();
}

function resolveUserTypeForCreation(rawType: unknown, rawSuperadminCode: unknown) {
  const requestedType = isEnumValue(USER_TYPES, rawType) ? rawType : 'USER';
  const configuredSuperadminCode = process.env.SUPERADMIN_SIGNUP_CODE;
  const providedCode = typeof rawSuperadminCode === 'string' ? rawSuperadminCode.trim() : '';
  const validSuperadminCode = configuredSuperadminCode !== undefined
    && configuredSuperadminCode.length > 0
    && providedCode.length > 0
    && sameSecret(providedCode, configuredSuperadminCode);

  if (validSuperadminCode) {
    return 'SUPERADMIN' as const;
  }

  return requestedType === 'SUPERADMIN' ? 'USER' as const : requestedType;
}

function sanitizeUserOutput(user: User) {
  return {
    id: user.id,
    username: user.username,
    mail: user.mail,
    registrationDate: user.registrationDate,
    type: user.type,
  };
}

async function findAll(req: Request, res: Response) {
  try {
    const items = await em.find(User, {});
    res.status(200).json({ message: 'found all users', data: items.map(sanitizeUserOutput) });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
}

async function findOne(req: Request, res: Response) {
  try {
    if (!req.authUser) {
      return res.status(401).json({ message: 'Auth required' });
    }

    const id = parseId(req.params.id);
    if (req.authUser.type !== 'SUPERADMIN' && req.authUser.id !== id) {
      return res.status(403).json({ message: 'Forbidden' });
    }

    const item = await em.findOneOrFail(User, { id });
    res.status(200).json({ message: 'found user', data: sanitizeUserOutput(item) });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
}

async function add(req: Request, res: Response) {
  try {
    const userInput = {
      ...req.body.sanitizeUserInput,
      type: resolveUserTypeForCreation(req.body.sanitizeUserInput.type, req.body.sanitizeUserInput.superadminCode),
    };
    delete (userInput as any).superadminCode;
    const invalid = validateUserInput(userInput, false);
    if (invalid) return res.status(400).json({ message: invalid });

    if (typeof userInput.password === 'string' && !isPasswordHashed(userInput.password)) {
      userInput.password = hashPassword(userInput.password);
    }

    const item = em.create(User, userInput);
    await em.flush();
    res.status(201).json({ message: 'user created', data: sanitizeUserOutput(item) });
  } catch (error: any) {
    if (isDuplicateMail(error)) return res.status(409).json({ message: 'Ya existe una cuenta con ese email.' });
    res.status(500).json({ message: error.message });
  }
}

async function update(req: Request, res: Response) {
  try {
    if (!req.authUser) {
      return res.status(401).json({ message: 'Auth required' });
    }

    const id = parseId(req.params.id);
    if (req.authUser.type !== 'SUPERADMIN' && req.authUser.id !== id) {
      return res.status(403).json({ message: 'Forbidden' });
    }

    const itemToUpdate = await em.getReference(User, id);
    const userInput = profileUpdate(req.body.sanitizeUserInput, req.authUser);
    if (userInput.type !== undefined && !isEnumValue(USER_TYPES, userInput.type)) {
      return res.status(400).json({ message: 'Invalid user type' });
    }
    const invalid = validateUserInput(userInput, true);
    if (invalid) return res.status(400).json({ message: invalid });

    if (typeof userInput.password === 'string' && !isPasswordHashed(userInput.password)) {
      userInput.password = hashPassword(userInput.password);
    }

    em.assign(itemToUpdate, userInput);
    await em.flush();
    res.status(200).json({ message: 'user updated', data: sanitizeUserOutput(itemToUpdate) });
  } catch (error: any) {
    if (error instanceof AccessError) return res.status(error.status).json({ message: error.message });
    if (isDuplicateMail(error)) return res.status(409).json({ message: 'Ya existe una cuenta con ese email.' });
    res.status(500).json({ message: error.message });
  }
}

async function remove(req: Request, res: Response) {
  try {
    const id = parseId(req.params.id);
    if (await em.count(Participant, { user: id })) return res.status(409).json({ message: 'La cuenta tiene historial de torneos y no puede eliminarse físicamente sin perderlo' });
    const item = em.getReference(User, id);
    em.remove(item);
    await em.flush();
    res.status(200).json({ message: 'user deleted' });
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
}

export { sanitizeUserInput, findAll, findOne, add, update, remove };
