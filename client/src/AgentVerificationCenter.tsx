
import { useEffect, useRef, useState, FormEvent } from 'react';
import { LockKeyhole, UploadCloud } from 'lucide-react';

const API = (import.meta.env.VITE_API_URL || '/api').replace(/\/$/, '');

async function api(path: string, options: RequestInit = {}) {
  const response = await fetch(API + path, {
    ...options,
    credentials: 'include',
    cache: 'no-store',
    headers: {
      ...(options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(options.headers || {})
    }
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
}

type Status = {
  levels: {
    level1: string;
    level2: string;
    level3: string;
  };
  documents?: Array<{
    id: string;
    type: string;
    status: string;
    reviewNote?: string | null;
  }>;
  reviews?: Array<{
    level: string;
    decision: string;
    note: string;
    createdAt: string;
  }>;
  profile: {
    legalName?: string | null;
    email?: string | null;
    phone?: string | null;
    operatingState?: string | null;
    operatingCity?: string | null;
    profilePhotoUrl?: string | null;
    reviewNote?: string | null;
  };
};

const pretty = (value: string) =>
  value.replaceAll('_', ' ').toLowerCase().replace(/\b\w/g, x => x.toUpperCase());

export default function AgentVerificationCenter({ onDone }: { onDone: () => void }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const [faceVideo, setFaceVideo] = useState<File | null>(null);
  const [recording, setRecording] = useState(false);
  const [capturePrompt, setCapturePrompt] = useState('Ready to begin');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cameraStream = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const captureTimers = useRef<number[]>([]);

  const [level1, setLevel1] = useState({
    legalName: '',
    operatingState: '',
    operatingCity: ''
  });

  const [company, setCompany] = useState(false);

  async function refresh() {
    setLoading(true);

    try {
      const data = await api('/agent/verification/status');
      setStatus(data);

      setLevel1(old => ({
        legalName: old.legalName || data.profile.legalName || '',
        operatingState: old.operatingState || data.profile.operatingState || '',
        operatingCity: old.operatingCity || data.profile.operatingCity || ''
      }));

    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function run(task: () => Promise<any>): Promise<boolean> {
    setBusy(true);
    setError('');
    setMessage('');

    try {
      const result = await task();
      setMessage(result?.message || 'Saved successfully.');
      await refresh();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  function clearCaptureTimers() {
    captureTimers.current.forEach(timer => window.clearTimeout(timer));
    captureTimers.current = [];
  }

  async function startFaceCapture() {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('This browser does not support camera video capture. Use an up-to-date browser over HTTPS.');
      return;
    }

    try {
      setError('');
      setFaceVideo(null);
      clearCaptureTimers();

      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false
      });

      cameraStream.current = stream;

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }

      const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8')
        ? 'video/webm;codecs=vp8'
        : 'video/webm';

      const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 650000 });
      const chunks: BlobPart[] = [];
      recorderRef.current = recorder;

      recorder.ondataavailable = event => {
        if (event.data.size) chunks.push(event.data);
      };

      recorder.onstop = () => {
        clearCaptureTimers();
        const blob = new Blob(chunks, { type: recorder.mimeType || 'video/webm' });

        if (blob.size) {
          setFaceVideo(new File([blob], 'guided-face-verification.webm', { type: blob.type }));
        }

        stream.getTracks().forEach(track => track.stop());
        cameraStream.current = null;
        recorderRef.current = null;
        setRecording(false);
        setCapturePrompt('Capture complete. Review the video status below.');
      };

      recorder.onerror = () => {
        clearCaptureTimers();
        stream.getTracks().forEach(track => track.stop());
        cameraStream.current = null;
        recorderRef.current = null;
        setRecording(false);
        setError('The camera recording failed. Please try again.');
      };

      recorder.start(250);
      setRecording(true);
      setCapturePrompt('Look straight at the camera');

      captureTimers.current = [
        window.setTimeout(() => setCapturePrompt('Slowly turn your head to the left'), 3000),
        window.setTimeout(() => setCapturePrompt('Slowly turn your head to the right'), 6000),
        window.setTimeout(() => setCapturePrompt('Gently shake your head, then open your mouth'), 9000),
        window.setTimeout(() => {
          setCapturePrompt('Keep looking at the camera');
          if (recorder.state !== 'inactive') recorder.stop();
        }, 12000)
      ];
    } catch (e) {
      cameraStream.current?.getTracks().forEach(track => track.stop());
      cameraStream.current = null;
      setRecording(false);
      setError((e as Error).message || 'Camera access failed. Allow camera permission and try again.');
    }
  }

  useEffect(() => () => {
    clearCaptureTimers();
    const recorder = recorderRef.current;

    if (recorder && recorder.state !== 'inactive') {
      recorder.onstop = null;
      recorder.stop();
    }

    cameraStream.current?.getTracks().forEach(track => track.stop());
  }, []);

  async function uploadPhoto() {
    const selectedPhoto = photoInputRef.current?.files?.[0];

    if (!selectedPhoto) {
      setError('Choose a profile photo first.');
      return;
    }

    const fd = new FormData();
    fd.append('profilePhoto', selectedPhoto);

    if (await run(() =>
      api('/agent/verification/profile-photo', {
        method: 'POST',
        body: fd
      })
    )) {
      if (photoInputRef.current) {
        photoInputRef.current.value = '';
      }
    }
  }

  async function submitLevel1(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();

    await run(() =>
      api('/agent/verification/level-1', {
        method: 'PUT',
        body: JSON.stringify(level1)
      })
    );
  }

  async function submitLevel2(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();

    if (!faceVideo) {
      setError('Complete the guided face video capture before submitting Level 2.');
      return;
    }

    const fd = new FormData(e.currentTarget);
    fd.set('isRegisteredCompany', String(company));
    fd.append('videoSelfie', faceVideo);

    if (await run(() =>
      api('/agent/verification/level-2', {
        method: 'POST',
        body: fd
      })
    )) setFaceVideo(null);
  }

  async function submitLevel3(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();

    const fd = new FormData(e.currentTarget);

    const deals = [
      {
        title: fd.get('dealOneTitle'),
        propertyLocation: fd.get('dealOneLocation'),
        transactionDate: fd.get('dealOneDate')
          ? `${fd.get('dealOneDate')}T00:00:00.000Z`
          : undefined,
        details: fd.get('dealOneDetails')
      },
      {
        title: fd.get('dealTwoTitle'),
        propertyLocation: fd.get('dealTwoLocation'),
        transactionDate: fd.get('dealTwoDate')
          ? `${fd.get('dealTwoDate')}T00:00:00.000Z`
          : undefined,
        details: fd.get('dealTwoDetails')
      }
    ];

    const body = new FormData();
    body.append('deals', JSON.stringify(deals));

    ['landlordName', 'landlordPhone', 'landlordRelationship', 'officeAddress'].forEach(k =>
      body.append(k, String(fd.get(k) || ''))
    );

    ['dealProofOne', 'dealProofTwo', 'landlordReference', 'officePhoto'].forEach(k => {
      const file = fd.get(k);
      if (file instanceof File && file.size) body.append(k, file);
    });

    await run(() =>
      api('/agent/verification/level-3', {
        method: 'POST',
        body
      })
    );
  }

  const fileField = (
    name: string,
    label: string,
    accept = '.pdf,.jpg,.jpeg,.png,.webp,video/mp4,video/webm',
    required = true
  ) => (
    <label className="file-label">
      <UploadCloud />
      {label}
      <input type="file" name={name} accept={accept} required={required} />
      <small>Private upload · Maximum 9MB</small>
    </label>
  );

  const state = (value?: string) => (
    <span
      className={`status-pill ${
        value === 'APPROVED'
          ? 'approved'
          : value === 'REJECTED' || value === 'REVOKED'
            ? 'rejected'
            : 'pending'
      }`}
    >
      {pretty(value || 'NOT_SUBMITTED')}
    </span>
  );

  if (loading) {
    return (
      <div className="stack-form">
        <p>Loading your verification record…</p>
      </div>
    );
  }

  return (
    <div className="stack-form agent-verification-center">
      <p className="modal-help">
        Sham Haven verifies agents in three stages. Your email and phone are collected as contact
        details; OTP verification is not required. Level 2 and Level 3 evidence is encrypted for
        private storage and can only be accessed by authorized reviewers.
      </p>

      {error && <p className="dash-notice" role="alert">{error}</p>}
      {message && <p className="dash-notice" role="status">{message}</p>}

      {status?.profile.reviewNote && (
        <p className="review-note">
          Latest administrator note: {status.profile.reviewNote}
        </p>
      )}

      {(status?.reviews ?? []).length > 0 && (
        <div className="application-meta">
          {(status?.reviews ?? []).map((review, i) => (
            <span key={`${review.level}-${review.createdAt}-${i}`}>
              <b>{pretty(review.level)} · {pretty(review.decision)}</b>
              {new Date(review.createdAt).toLocaleString()}
              <small>{review.note}</small>
            </span>
          ))}
        </div>
      )}

      <div className="verification-level-head">
        <b>Level 1 · Contact and identity profile</b>
        {state(status?.levels.level1)}
      </div>

      <div className="verification-checks">
        <span>Email · {status?.profile.email || 'Not provided'}</span>
        <span>Phone · {status?.profile.phone || 'Not provided'}</span>
      </div>

      <button type="button" className="text-btn" disabled={busy} onClick={() => void refresh()}>
        Refresh contact details
      </button>

      <label>
        Clear profile photo
        <input
          ref={photoInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
        />
      </label>

      <button
        type="button"
        className="text-btn"
        disabled={busy}
        onClick={() => void uploadPhoto()}
      >
        Upload profile photo
      </button>

      {status?.profile.profilePhotoUrl && (
        <img
          src={status.profile.profilePhotoUrl}
          alt="Agent profile"
          style={{ width: 88, height: 88, objectFit: 'cover', borderRadius: 12 }}
        />
      )}

      {status?.levels.level1 === 'APPROVED' ? (
        <p className="modal-help">
          Level 1 is approved. If your identity details need to change, contact Sham Haven
          support so the change can be reviewed safely.
        </p>
      ) : status?.levels.level1 === 'REVOKED' ? (
        <p className="modal-help">Level 1 verification has been revoked. Contact Sham Haven support.</p>
      ) : (
        <form onSubmit={submitLevel1}>
          <label>
            Legal name (must match your NIN)
            <input
              required
              minLength={3}
              value={level1.legalName}
              onChange={e => setLevel1({ ...level1, legalName: e.target.value })}
            />
          </label>

          <div className="form-row">
            <label>
              Operating state
              <input
                required
                value={level1.operatingState}
                onChange={e => setLevel1({ ...level1, operatingState: e.target.value })}
              />
            </label>

            <label>
              Operating city
              <input
                required
                value={level1.operatingCity}
                onChange={e => setLevel1({ ...level1, operatingCity: e.target.value })}
              />
            </label>
          </div>

          <button
            className="gold-btn full"
            disabled={
              busy ||
              !status?.profile.profilePhotoUrl ||
              ['PENDING', 'UNDER_REVIEW'].includes(status?.levels.level1 || '')
            }
          >
            Submit Level 1 for review
          </button>
        </form>
      )}

      {(status?.documents ?? []).length > 0 && (
        <div className="application-meta">
          {(status?.documents ?? []).map(doc => (
            <span key={doc.id}>
              <b>{pretty(doc.type)}</b>
              {pretty(doc.status)}
              {doc.reviewNote ? ` · ${doc.reviewNote}` : ''}
            </span>
          ))}
        </div>
      )}

      <div className="verification-level-head">
        <b>Level 2 · Identity and document verification</b>
        {state(status?.levels.level2)}
      </div>

      {status?.levels.level1 === 'APPROVED' && status?.levels.level2 === 'APPROVED' ? (
        <p className="modal-help">
          Level 2 identity verification is approved. Contact support if your NIN or identity
          information needs to be changed.
        </p>
      ) : status?.levels.level1 === 'APPROVED' &&
        !['PENDING', 'UNDER_REVIEW'].includes(status?.levels.level2 || '') ? (
        <form onSubmit={submitLevel2}>
          <label>
            Bank account holder name
            <input name="bankAccountHolderName" required minLength={3} />
            <small>
              Must match your approved legal name. We do not collect your bank account number;
              this name comparison does not independently verify bank-account ownership.
            </small>
          </label>

          <label>
            Guarantor full name
            <input name="guarantorName" required />
          </label>

          <div className="form-row">
            <label>
              Guarantor phone
              <input name="guarantorPhone" required />
            </label>

            <label>
              Relationship
              <input name="guarantorRelationship" required />
            </label>
          </div>

          <label className="checkline">
            <input
              type="checkbox"
              checked={company}
              onChange={e => setCompany(e.target.checked)}
            />
            I am registering an agency/company
          </label>

          {fileField('ninDocument', 'Upload your NIN document', 'application/pdf,image/jpeg,image/png,image/webp')}

          <div className="guided-face-capture">
            <b>Guided face video · one short recording</b>
            <p className="modal-help">
              Allow camera access, keep your face clearly visible, and follow each instruction.
              The 12-second video is supporting evidence only; an administrator will manually
              compare it with your NIN document. No automated face recognition is used.
            </p>

            <video
              ref={videoRef}
              autoPlay
              muted
              playsInline
              style={{ width: '100%', maxWidth: 360, aspectRatio: '4 / 3', objectFit: 'cover', borderRadius: 12, background: '#111' }}
            />

            <p className="modal-help" role="status">{capturePrompt}</p>

            {recording ? (
              <span className="status-pill pending">Recording · follow the prompts</span>
            ) : (
              <button type="button" className="gold-btn" disabled={busy} onClick={() => void startFaceCapture()}>
                {faceVideo ? 'Record video again' : 'Start guided face video'}
              </button>
            )}

            {faceVideo && (
              <p className="modal-help">
                Video captured ({Math.ceil(faceVideo.size / 1024)} KB). It will be uploaded privately with your application.
              </p>
            )}
          </div>

          {fileField('addressProof', 'Proof of residential address', 'application/pdf,image/jpeg,image/png,image/webp')}

          {company && fileField('cacCertificate', 'CAC certificate', 'application/pdf,image/jpeg,image/png,image/webp')}

          <button className="gold-btn full" disabled={busy || recording || !faceVideo}>
            Submit Level 2 documents
          </button>
        </form>
      ) : (
        <p className="modal-help">
          {['PENDING', 'UNDER_REVIEW'].includes(status?.levels.level2 || '')
            ? 'Your Level 2 documents are awaiting administrator review.'
            : 'Level 1 approval is required before Level 2 becomes available.'}
        </p>
      )}

      <div className="verification-level-head">
        <b>Level 3 · Trusted Agent application (optional)</b>
        {state(status?.levels.level3)}
      </div>

      {status?.levels.level3 === 'APPROVED' ? (
        <p className="modal-help">
          You have Trusted Agent status. Contact support if your evidence or business details
          need to be updated.
        </p>
      ) : status?.levels.level2 === 'APPROVED' &&
        !['PENDING', 'UNDER_REVIEW'].includes(status?.levels.level3 || '') ? (
        <>
          <p className="modal-help">
            Level 3 is optional and is not required to publish properties. Approval adds the
            gold Trusted Agent badge.
          </p>

          <form onSubmit={submitLevel3}>
            <h4>Previous property deal 1</h4>

            <label>
              Deal description
              <input name="dealOneTitle" required />
            </label>

            <label>
              Property location
              <input name="dealOneLocation" required />
            </label>

            <label>
              Transaction date
              <input name="dealOneDate" type="date" />
            </label>

            <label>
              Additional details
              <textarea name="dealOneDetails" />
            </label>

            {fileField('dealProofOne', 'Proof of first completed deal', 'application/pdf,image/jpeg,image/png,image/webp')}

            <h4>Previous property deal 2</h4>

            <label>
              Deal description
              <input name="dealTwoTitle" required />
            </label>

            <label>
              Property location
              <input name="dealTwoLocation" required />
            </label>

            <label>
              Transaction date
              <input name="dealTwoDate" type="date" />
            </label>

            <label>
              Additional details
              <textarea name="dealTwoDetails" />
            </label>

            {fileField('dealProofTwo', 'Proof of second completed deal', 'application/pdf,image/jpeg,image/png,image/webp')}

            <h4>Landlord reference</h4>

            <label>
              Landlord full name
              <input name="landlordName" required />
            </label>

            <div className="form-row">
              <label>
                Landlord phone
                <input name="landlordPhone" required />
              </label>

              <label>
                Relationship
                <input name="landlordRelationship" required />
              </label>
            </div>

            {fileField('landlordReference', 'Landlord reference document', 'application/pdf,image/jpeg,image/png,image/webp')}

            <h4>Business office</h4>

            <label>
              Office address
              <input name="officeAddress" required />
            </label>

            {fileField('officePhoto', 'Photo of your business office', 'image/jpeg,image/png,image/webp')}

            <button className="gold-btn full" disabled={busy}>
              Apply for Trusted Agent status
            </button>
          </form>
        </>
      ) : (
        <p className="modal-help">
          {['PENDING', 'UNDER_REVIEW'].includes(status?.levels.level3 || '')
            ? 'Your Trusted Agent application is awaiting administrator review.'
            : 'Level 2 approval is required before you can apply for Trusted Agent status.'}
        </p>
      )}

      <p className="modal-help">
        <LockKeyhole size={15} /> Identity documents are private. Only authorized administrators
        can access them, and administrator access is logged. OTP delivery depends on configured
        email and SMS provider credentials.
      </p>

      <button type="button" className="text-btn" onClick={onDone}>
        Close verification
      </button>
    </div>
  );
}
