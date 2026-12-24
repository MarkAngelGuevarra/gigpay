import { useCallback, useState, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Sparkles,
  Wallet,
  Lock,
  ArrowRight,
  ArrowLeft,
  RotateCcw,
  CheckCircle2,
  X,
  Landmark,
  FileCheck,
  Check,
  UserCheck,
  Briefcase,
  Play
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useTasks } from '../context/TaskContext';

const STORAGE_KEY = 'gigpay_guide_state_v1';

function setNativeValue(element, value) {
  if (!element) return;
  const valueSetter = Object.getOwnPropertyDescriptor(element, 'value')?.set;
  const prototype = Object.getPrototypeOf(element);
  const prototypeValueSetter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  if (prototypeValueSetter && valueSetter !== prototypeValueSetter) {
    prototypeValueSetter.call(element, value);
  } else if (valueSetter) {
    valueSetter.call(element, value);
  } else {
    element.value = value;
  }
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

function waitForElement(selectorOrFn, timeout = 1200) {
  return new Promise((resolve) => {
    const startTime = Date.now();
    const check = () => {
      try {
        const el = typeof selectorOrFn === 'function' ? selectorOrFn() : document.querySelector(selectorOrFn);
        if (el) {
          resolve(el);
          return;
        }
      } catch {
        // ignore DOM query selector errors
      }
      if (Date.now() - startTime >= timeout) {
        resolve(null);
        return;
      }
      setTimeout(check, 40);
    };
    check();
  });
}

function spotlightElement(el) {
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const prevTransition = el.style.transition;
  const prevBoxShadow = el.style.boxShadow;
  const prevOutline = el.style.outline;
  
  el.style.transition = 'all 0.3s ease';
  el.style.boxShadow = '0 0 25px #00f2fe, 0 0 10px rgba(0, 242, 254, 0.8)';
  el.style.outline = '2px solid #00f2fe';
  
  setTimeout(() => {
    el.style.boxShadow = prevBoxShadow;
    el.style.outline = prevOutline;
    el.style.transition = prevTransition;
  }, 2600);
}

const CLIENT_STEPS = [
  {
    step: 1,
    title: 'Connect Testnet Wallet',
    badge: 'Step 1 of 4 • Wallet Setup',
    icon: Wallet,
    teacherVoice: '👋 Welcome! I am your Testnet Guide Coach. On mobile, you do NOT need any extension—we create a practice Testnet wallet in this browser and fund it with free test XLM (this can take up to 30 seconds).',
    description: 'Your practice wallet is created for you after you sign in. Wait until the top bar shows a balance.',
    actionLabel: 'Connect Testnet Wallet',
    actionType: 'connect_wallet',
    tip: 'No browser extension needed on mobile: our fallback wallet is auto-provisioned!'
  },
  {
    step: 2,
    title: 'Lock Milestone Escrow',
    badge: 'Step 2 of 4 • Fund Escrow',
    icon: Lock,
    teacherVoice: 'Create an escrow task! Tap below to 1-click auto-fill sample milestone data (2 XLM) and highlight "Lock Funds in Escrow".',
    description: 'Deposit native XLM into the Soroban escrow contract on Stellar Testnet. Funds are locked safely until you review deliverables.',
    actionLabel: '⚡ Fill Sample Task (2 XLM)',
    actionType: 'fill_sample_task',
    tip: "Your partner's payout address must be filled in (scan their QR first). You can't pay your own address."
  },
  {
    step: 3,
    title: 'Review Work or Dispute',
    badge: 'Step 3 of 4 • Review & Quality',
    icon: FileCheck,
    teacherVoice: 'Once the freelancer submits proof, review deliverables! You can test both the release flow and pausing release with a dispute.',
    description: 'Inspect attached GitHub PRs, live demo URLs, or Google Docs. If specs are not met, Pause Release & Dispute blocks the release in GigPay until you resolve it.',
    actionLabel: 'Show Tasks to Review',
    actionType: 'scroll_escrows',
    tip: 'A disputed task cannot be released until the client resolves the dispute. (The pause is enforced by GigPay; the contract itself has no dispute state.)'
  },
  {
    step: 4,
    title: 'Authorize Release',
    badge: 'Step 4 of 4 • On-Chain Settlement',
    icon: CheckCircle2,
    teacherVoice: 'Work checked? Tap below, type CONFIRM, and the locked XLM goes to your partner on Stellar Testnet.',
    description: 'Sends the locked XLM to your freelancer. The payment can be seen on Stellar Expert.',
    actionLabel: 'Approve & Release Milestone',
    actionType: 'scroll_escrows',
    tip: 'Typing CONFIRM prevents accidental releases. Release from the same browser you locked the payment in.'
  }
];

const FREELANCER_STEPS = [
  {
    step: 1,
    title: 'Switch to Freelancer Role',
    badge: 'Step 1 of 5 • Dual Persona',
    icon: UserCheck,
    teacherVoice: 'Signed up as a Freelancer on your own phone? Open the Freelancer Portal. Your client partner uses their own phone and account.',
    description: 'One person, one device, one role: your practice wallet is your payout address, so it must stay yours.',
    actionLabel: 'Open Freelancer Portal',
    actionType: 'switch_to_freelancer_role',
    tip: 'Pick "Freelancer (Working)" when you sign up. Testing both roles on one device makes the client pay their own wallet.'
  },
  {
    step: 2,
    title: 'Discover Available Tasks',
    badge: 'Step 2 of 5 • Browse Escrows',
    icon: Briefcase,
    teacherVoice: 'Browse the "Available Funded Tasks" feed. A task marked funded has its payment locked in the smart contract before you begin work.',
    description: 'Review task milestones, XLM reward amounts, and client details. Funded tasks have their payment locked in the escrow contract; only the client can release it.',
    actionLabel: 'Scroll to Available Tasks',
    actionType: 'scroll_available',
    tip: 'Tasks marked "locked on-chain" are funded in Soroban contract CAUU2O...7RD3. Each card also shows which payout address it pays.'
  },
  {
    step: 3,
    title: 'Accept Escrow Contract',
    badge: 'Step 3 of 5 • Lock Agreement',
    icon: Check,
    teacherVoice: 'Found a task that pays your payout address? Tap "Accept Work" to take it on.',
    description: 'The payout address is set by the client when they fund the escrow. Accepting moves the task to "In Progress" so the client knows you are working on it.',
    actionLabel: 'Accept Open Task',
    actionType: 'scroll_accept',
    tip: 'You can only accept tasks whose escrow pays your own payout address.'
  },
  {
    step: 4,
    title: 'Submit Proof of Work',
    badge: 'Step 4 of 5 • Deliverable Proof',
    icon: Sparkles,
    teacherVoice: 'Submit proof of your completed work! Auto-fill a practice note, then attach a deliverable URL (Google Docs, GitHub, or Loom).',
    description: 'Attach GitHub PRs, Loom videos, or document links. Non-dev testers can use the 1-click sample note and paste any https:// deliverable link.',
    actionLabel: '⚡ Auto-Fill Sample Deliverables',
    actionType: 'autofill_proof',
    tip: 'Proof of work requires at least one valid https:// deliverable link.'
  },
  {
    step: 5,
    title: 'Get Paid & Check It On-Chain',
    badge: 'Step 5 of 5 • On-Chain Payout',
    icon: Landmark,
    teacherVoice: 'Proof submitted! When the client approves, the escrow pays your payout address directly on Stellar Testnet.',
    description: 'After approval, open your account on Stellar Expert to see the payment arrive. Testnet XLM is practice money; bank or GCash withdrawal is not part of this pilot.',
    actionLabel: '🔎 Check My Balance on Stellar Expert',
    actionType: 'open_explorer',
    tip: 'Payment lands within seconds of the client approving the task.'
  }
];

export default function PilotGuideWidget() {
  const location = useLocation();
  const navigate = useNavigate();
  const { publicKey, connectTesterWallet, connectWallet, switchRole, user } = useAuth();
  const { addToast } = useToast();
  const { tasks } = useTasks();
  // The offline demo account sends nothing to Stellar: its progress toasts must say they are a simulation.
  const isSimUser = !!(user?.is_simulation_mode || user?.user_metadata?.is_simulation_mode || String(user?.id || '').startsWith('demo-'));
  const sim = useCallback((real, simulated) => (isSimUser ? simulated : real), [isSimUser]);

  const [state, setState] = useState(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        return {
          clientStep: typeof parsed.clientStep === 'number' ? Math.max(1, Math.min(4, parsed.clientStep)) : 1,
          freelancerStep: typeof parsed.freelancerStep === 'number' ? Math.max(1, Math.min(5, parsed.freelancerStep)) : 1,
          activeTour: parsed.activeTour === 'freelancer' ? 'freelancer' : 'client',
          isMinimized: Boolean(parsed.isMinimized),
          isDismissed: Boolean(parsed.isDismissed)
        };
      }
    } catch (e) {
      console.warn('Could not read pilot guide state from localStorage:', e);
    }
    return {
      clientStep: 1,
      freelancerStep: 1,
      activeTour: 'client',
      // The open guide covers about a third of a phone screen and, on desktop, the Create Task form.
      // Everyone starts with the small "Testnet Guide" pill and opens it when they want it.
      isMinimized: true,
      isDismissed: false
    };
  });

  const isMountedRef = useRef(false);
  const prevTasksCountRef = useRef(tasks?.length || 0);
  const prevTasksRef = useRef(tasks || []);
  const prevWalletRef = useRef(publicKey);

  // Automatically adapt active tour based on current route
  useEffect(() => {
    if (location.pathname.startsWith('/freelancer')) {
      setState(prev => {
        if (prev.activeTour !== 'freelancer') {
          return { ...prev, activeTour: 'freelancer' };
        }
        return prev;
      });
    } else if (location.pathname.startsWith('/client')) {
      setState(prev => {
        if (prev.activeTour !== 'client') {
          return { ...prev, activeTour: 'client' };
        }
        return prev;
      });
    }
  }, [location.pathname]);

  // Persist state changes to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      console.warn('Could not write pilot guide state to localStorage:', e);
    }
  }, [state]);

  const isClient = state.activeTour === 'client';
  const steps = isClient ? CLIENT_STEPS : FREELANCER_STEPS;
  const currentStep = isClient ? state.clientStep : state.freelancerStep;
  const totalSteps = steps.length;
  const activeStepData = steps[currentStep - 1] || steps[0];
  const StepIcon = activeStepData.icon;

  // Reactive Step Advancement: Smoothly detects action completions without full-screen interruptions
  useEffect(() => {
    if (!isMountedRef.current) {
      isMountedRef.current = true;
      prevTasksCountRef.current = tasks?.length || 0;
      prevTasksRef.current = tasks || [];
      prevWalletRef.current = publicKey;
      return;
    }

    const currentTasks = tasks || [];
    const prevTasks = prevTasksRef.current || [];

    // Automatic step changes advance the tour but leave it minimized if it is, so it never pops open
    // over the form a student is using; the toast says what is next.
    // Client Step 1 -> Step 2 upon wallet connection
    if (isClient && state.clientStep === 1 && publicKey && !prevWalletRef.current) {
      setState(prev => ({ ...prev, clientStep: 2 }));
      addToast(sim('🎉 Testnet Wallet Connected! Next: Lock Milestone Escrow.', 'Simulation: demo wallet connected (nothing on-chain). Next: Lock Milestone Escrow.'), sim('success', 'info'));
    }

    // Client Step 2 -> Step 3 only when the signed-in client locks a newly created own task
    const isOwnCreatedTask = (t) => !!t && (
      isSimUser
        ? (!t.client_id || String(t.client_id).startsWith('demo-') || t.client_id === user?.id)
        : t.client_id === user?.id
    );
    const nowMs = Date.now();
    const newlyLockedOwn = currentTasks.some((t) =>
      isOwnCreatedTask(t) &&
      !prevTasks.some((pt) => pt.id === t.id) &&
      (isSimUser || (t.created_at && nowMs - Date.parse(t.created_at) < 120000))
    );
    if (isClient && state.clientStep === 2 && newlyLockedOwn) {
      setState(prev => ({ ...prev, clientStep: 3 }));
      addToast(sim('Payment locked. Next: your partner taps "Accept Work" on their phone, then submits their work.', 'Simulation: practice task saved, nothing locked on-chain. Step 3: Switch to Freelancer to accept.'), 'info');
    }

    // Freelancer Step 3 -> Step 4 when task is accepted
    if (!isClient && state.freelancerStep === 3) {
      const newlyAccepted = currentTasks.some(t =>
        t.status === 'In Progress' &&
        prevTasks.find(pt => pt.id === t.id)?.status === 'Available'
      );
      if (newlyAccepted) {
        setState(prev => ({ ...prev, freelancerStep: 4 }));
        addToast(sim('🎉 Task accepted! Step 4: Submit Proof of Work.', 'Simulation: task accepted in this browser. Step 4: Submit Proof of Work.'), sim('success', 'info'));
      }
    }

    // Freelancer Step 4 -> Step 5 when proof is submitted
    if (!isClient && state.freelancerStep === 4) {
      const newlySubmitted = currentTasks.some(t =>
        t.proof_attached &&
        !prevTasks.find(pt => pt.id === t.id)?.proof_attached
      );
      if (newlySubmitted) {
        setState(prev => ({ ...prev, freelancerStep: 5 }));
        addToast(sim('🎉 Deliverables submitted! Step 5: Get Paid & Check It On-Chain.', 'Simulation: deliverables saved in this browser. Step 5: Get Paid.'), sim('success', 'info'));
      }
    }

    // Client Step 4: Payout released
    if (isClient && state.clientStep === 4) {
      const newlyCompleted = currentTasks.some(t =>
        t.status === 'Completed' &&
        prevTasks.find(pt => pt.id === t.id)?.status !== 'Completed'
      );
      if (newlyCompleted) {
        addToast(sim('Task marked Completed. Its card links the release transaction once Stellar Testnet confirms it.', 'Simulation: task completed in this browser. No payment was sent on Stellar Testnet.'), 'info');
      }
    }

    prevTasksCountRef.current = currentTasks.length;
    prevTasksRef.current = currentTasks;
    prevWalletRef.current = publicKey;
  }, [tasks, publicKey, isClient, isSimUser, user?.id, state.clientStep, state.freelancerStep, addToast, sim]);

  const handleNext = () => {
    if (currentStep < totalSteps) {
      setState(prev => ({
        ...prev,
        [isClient ? 'clientStep' : 'freelancerStep']: currentStep + 1,
        isMinimized: false
      }));
    } else {
      addToast(`🎉 Awesome job! You completed the ${isClient ? 'Client' : 'Freelancer'} onboarding tour!`, 'success');
      setState(prev => ({ ...prev, isMinimized: true }));
    }
  };

  const handlePrev = () => {
    if (currentStep > 1) {
      setState(prev => ({
        ...prev,
        [isClient ? 'clientStep' : 'freelancerStep']: currentStep - 1,
        isMinimized: false
      }));
    }
  };

  const handleRestart = () => {
    setState(prev => ({
      ...prev,
      [isClient ? 'clientStep' : 'freelancerStep']: 1,
      isMinimized: false
    }));
    addToast(`Restarted ${isClient ? 'Client' : 'Freelancer'} Tour at Step 1`, 'info');
  };

  // The tour tabs only change which steps are shown. They used to switch the signed-in student's role and
  // page, which broke two-phone pairs (a client tapping the Freelancer tab became a freelancer).
  const handleSelectTour = (tour) => {
    setState(prev => ({ ...prev, activeTour: tour, isMinimized: false }));
  };

  // Execute Action and smoothly fade/minimize the instruction card with 0 interruption
  const handleExecuteAction = async (actionType) => {
    setState(prev => ({ ...prev, isMinimized: true }));

    // Every guided action needs the tester's own account. Signed-out taps used to create a shared offline
    // demo user whose tasks no partner can see and which can never count as pilot activity.
    if (!user) {
      navigate('/auth');
      addToast('Sign up with your own email first (tap "Sign Up (New Tester)"), then continue the guide.', 'info');
      return;
    }

    switch (actionType) {
      case 'connect_wallet': {
        try {
          if (typeof connectTesterWallet === 'function') {
            const { publicKey: practiceAddress } = (await connectTesterWallet()) || {};
            if (practiceAddress === null) {
              addToast('Tap Connect Wallet at the top, then start a new practice wallet or restore yours from its backup file.', 'info');
              break;
            }
            addToast('Practice Testnet wallet connected. Test XLM may take up to 30 seconds to arrive.', 'success');
          } else if (typeof connectWallet === 'function') {
            await connectWallet();
            addToast('Wallet connected!', 'success');
          }
          const walletBtn = document.querySelector('.btn-outline');
          if (walletBtn) spotlightElement(walletBtn);
        } catch (err) {
          addToast('Wallet connection notice: ' + (err?.message || err), 'warning');
        }
        break;
      }

      case 'fill_sample_task': {
        if (location.pathname !== '/client') {
          navigate('/client');
        }

        const sampleBtn = await waitForElement(() => {
          return Array.from(document.querySelectorAll('button')).find(b =>
            !b.closest('.pilot-guide-widget') && b.textContent.includes('Fill Sample Task')
          );
        }, 1200);

        if (sampleBtn) {
          sampleBtn.click();
          spotlightElement(sampleBtn);
        } else {
          const titleInput = await waitForElement(() => {
            return document.querySelector('input[placeholder*="Logo Design"]') ||
                   document.querySelector('input[placeholder*="Title"]') ||
                   Array.from(document.querySelectorAll('input[type="text"]')).find(i => !i.closest('.pilot-guide-widget'));
          }, 800);

          const amountInput = document.querySelector('input[placeholder="e.g. 5"]') ||
                              Array.from(document.querySelectorAll('input[type="number"]')).find(i => !i.closest('.pilot-guide-widget'));

          if (titleInput) setNativeValue(titleInput, 'UI/UX Prototype & Soroban Integration');
          if (amountInput) setNativeValue(amountInput, '2');
          addToast('Sample 2 XLM milestone loaded! Tap "Lock Funds in Escrow".', 'success');
        }

        const lockBtn = await waitForElement(() => {
          return Array.from(document.querySelectorAll('button')).find(b =>
            !b.closest('.pilot-guide-widget') && b.textContent.includes('Lock Funds in Escrow')
          );
        }, 600);
        if (lockBtn) {
          spotlightElement(lockBtn);
        } else {
          const form = document.querySelector('form');
          if (form) spotlightElement(form);
        }
        break;
      }

      case 'scroll_escrows': {
        if (location.pathname !== '/client') {
          navigate('/client');
        }
        const approveBtn = await waitForElement(() => {
          return Array.from(document.querySelectorAll('button')).find(b =>
            !b.closest('.pilot-guide-widget') && b.textContent.includes('Approve & Release') && !b.disabled
          );
        }, 1200);

        if (approveBtn) {
          spotlightElement(approveBtn);
          approveBtn.click();
          addToast('Milestone Release Modal opened: type CONFIRM in all-caps to release.', 'info');
        } else {
          const panels = document.querySelectorAll('.glass-panel');
          if (panels && panels.length > 1) {
            spotlightElement(panels[1]);
          }
          addToast('Accept a task in Freelancer mode first to unlock release.', 'info');
        }
        break;
      }

      case 'switch_to_freelancer_role': {
        if (isSimUser) {
          if (typeof switchRole === 'function') {
            switchRole('freelancer');
          }
          if (location.pathname !== '/freelancer') {
            navigate('/freelancer');
          }
          addToast('Freelancer Role active! Discover funded tasks below.', 'success');
        } else {
          setState(prev => ({ ...prev, activeTour: 'freelancer' }));
          addToast('Real accounts keep one role. Open GigPay as Freelancer on a second device or browser.', 'info');
        }
        break;
      }

      case 'scroll_available': {
        if (location.pathname !== '/freelancer') {
          navigate('/freelancer');
        }
        const targetHeading = await waitForElement(() => {
          return Array.from(document.querySelectorAll('h3')).find(h =>
            !h.closest('.pilot-guide-widget') && h.textContent.includes('Available')
          );
        }, 1200);

        if (targetHeading) {
          spotlightElement(targetHeading);
        }
        break;
      }

      case 'scroll_accept': {
        if (location.pathname !== '/freelancer') {
          navigate('/freelancer');
        }
        const acceptBtn = await waitForElement(() => {
          return Array.from(document.querySelectorAll('button')).find(b =>
            !b.closest('.pilot-guide-widget') && b.textContent.includes('Accept Work')
          );
        }, 1200);

        if (acceptBtn) {
          spotlightElement(acceptBtn);
          addToast('Tap "Accept Work" to lock agreement in Soroban escrow!', 'info');
        } else {
          addToast('No open available tasks right now. Create one in Client Mode first!', 'info');
        }
        break;
      }

      case 'autofill_proof': {
        if (location.pathname !== '/freelancer') {
          navigate('/freelancer');
        }

        let autoFillBtn = Array.from(document.querySelectorAll('button')).find(b =>
          !b.closest('.pilot-guide-widget') && b.textContent.includes('1-Click Auto-Fill Sample')
        );

        if (!autoFillBtn) {
          const expandBtn = await waitForElement(() => {
            return Array.from(document.querySelectorAll('button')).find(b =>
              !b.closest('.pilot-guide-widget') && (b.textContent.includes('Attach Proof') || b.textContent.includes('Update Proof'))
            );
          }, 1200);

          if (expandBtn) {
            spotlightElement(expandBtn);
            expandBtn.click();
            autoFillBtn = await waitForElement(() => {
              return Array.from(document.querySelectorAll('button')).find(b =>
                !b.closest('.pilot-guide-widget') && b.textContent.includes('1-Click Auto-Fill Sample')
              );
            }, 600);
          }
        }

        if (autoFillBtn) {
          autoFillBtn.click();
          spotlightElement(autoFillBtn);
        } else {
          const notesInput = document.querySelector('textarea[placeholder*="description of work"]');
          if (notesInput) setNativeValue(notesInput, 'Test submission: no real deliverable (GigPay practice run).');
          if (notesInput) {
            addToast('Filled a practice note. Add a real link if you have one.', 'info');
          } else {
            addToast('Accept an active task first to attach proof of work deliverables.', 'warning');
          }
        }
        break;
      }

      case 'open_explorer': {
        if (location.pathname !== '/freelancer') {
          navigate('/freelancer');
        }
        const explorerLink = await waitForElement(() => {
          return Array.from(document.querySelectorAll('a')).find(a =>
            !a.closest('.pilot-guide-widget') && a.textContent.includes('Check my balance on Stellar Expert')
          );
        }, 1200);

        if (explorerLink) {
          spotlightElement(explorerLink);
          addToast('Tap the highlighted link to see your Testnet balance on Stellar Expert.', 'info');
        } else {
          addToast('Connect your wallet on the Freelancer Portal to see your balance link.', 'warning');
        }
        break;
      }

      default:
        break;
    }
  };

  // Re-open pill if dismissed
  if (state.isDismissed) {
    return (
      <>
        <style>{`
          @keyframes pilotPillGlow {
            0%, 100% { box-shadow: 0 0 10px rgba(0, 242, 254, 0.4); }
            50% { box-shadow: 0 0 20px rgba(0, 242, 254, 0.8); }
          }
        `}</style>
        <button
          type="button"
          onClick={() => setState(prev => ({ ...prev, isDismissed: false, isMinimized: false }))}
          style={{
            position: 'fixed',
            bottom: '20px',
            right: '20px',
            zIndex: 9999,
            cursor: 'pointer',
            background: 'rgba(13, 21, 39, 0.94)',
            border: '1.5px solid rgba(0, 242, 254, 0.35)',
            borderRadius: '999px',
            padding: '0.65rem 1.15rem',
            boxShadow: '0 10px 30px rgba(0, 0, 0, 0.8), 0 0 16px rgba(0, 242, 254, 0.4)',
            backdropFilter: 'blur(16px)',
            WebkitBackdropFilter: 'blur(16px)',
            color: '#00f2fe',
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
            fontSize: '0.86rem',
            fontWeight: 800,
            animation: 'pilotPillGlow 3s infinite',
            maxWidth: 'calc(100vw - 32px)',
            boxSizing: 'border-box',
            touchAction: 'manipulation',
            minHeight: '44px'
          }}
          title="Open Testnet Guide Coach"
        >
          <span
            style={{
              width: '10px',
              height: '10px',
              borderRadius: '50%',
              background: '#00f2fe',
              boxShadow: '0 0 8px #00f2fe'
            }}
          />
          <span>🚀 Testnet Guide</span>
        </button>
      </>
    );
  }

  // Minimized Sleek Pill (Zero screen obstruction on mobile phones)
  if (state.isMinimized) {
    return (
      <>
        <style>{`
          @keyframes pilotGlowPulse {
            0%, 100% {
              box-shadow: 0 0 0 0 rgba(0, 242, 254, 0.7);
              transform: scale(1);
            }
            50% {
              box-shadow: 0 0 0 8px rgba(0, 242, 254, 0);
              transform: scale(1.02);
            }
          }
          @keyframes pilotPulseIndicator {
            0%, 100% {
              box-shadow: 0 0 0 0 rgba(0, 242, 254, 0.8);
            }
            50% {
              box-shadow: 0 0 0 10px rgba(0, 242, 254, 0);
            }
          }
          @media (max-width: 600px) {
            .pilot-guide-min-pill {
              bottom: 12px !important;
              right: 12px !important;
              left: auto !important;
              padding: 0.5rem 0.85rem !important;
              font-size: 0.8rem !important;
              min-height: 38px !important;
            }
          }
        `}</style>
        <div
          className="pilot-guide-min-pill"
          onClick={() => setState(prev => ({ ...prev, isMinimized: false }))}
          style={{
            position: 'fixed',
            bottom: '20px',
            right: '20px',
            zIndex: 9999,
            cursor: 'pointer',
            background: 'rgba(13, 21, 39, 0.94)',
            border: '1.5px solid rgba(0, 242, 254, 0.35)',
            borderRadius: '999px',
            padding: '0.6rem 1.15rem',
            boxShadow: '0 12px 32px rgba(0, 0, 0, 0.75), 0 0 24px rgba(0, 242, 254, 0.4)',
            backdropFilter: 'blur(16px)',
            WebkitBackdropFilter: 'blur(16px)',
            color: 'white',
            display: 'flex',
            alignItems: 'center',
            gap: '0.65rem',
            fontSize: '0.86rem',
            fontWeight: 700,
            maxWidth: 'calc(100vw - 32px)',
            boxSizing: 'border-box',
            transition: 'all 0.25s ease',
            userSelect: 'none',
            touchAction: 'manipulation',
            minHeight: '42px'
          }}
          role="button"
          tabIndex={0}
          title="Open Testnet Guide Coach"
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
            <span
              style={{
                display: 'inline-block',
                width: '10px',
                height: '10px',
                borderRadius: '50%',
                background: '#00f2fe',
                boxShadow: '0 0 10px #00f2fe',
                animation: 'pilotGlowPulse 2.4s infinite'
              }}
            />
            <span style={{ color: '#ffffff', fontWeight: 700 }}>
              🚀 Testnet Guide (Step {currentStep}/{totalSteps}) ▾
            </span>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setState(prev => ({ ...prev, isDismissed: true }));
            }}
            style={{
              background: 'rgba(255, 255, 255, 0.1)',
              border: 'none',
              borderRadius: '50%',
              color: '#cbd5e1',
              cursor: 'pointer',
              width: '24px',
              height: '24px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              marginLeft: '0.25rem'
            }}
            title="Dismiss Guide"
          >
            <X size={13} />
          </button>
        </div>
      </>
    );
  }

  // Non-Interruptive Fading Guidance Card (Floating gently in the corner without dimming or blocking the page)
  return (
    <>
      <style>{`
        @keyframes pilotFadeIn {
          from {
            opacity: 0;
            transform: translateY(16px) scale(0.97);
          }
          to {
            opacity: 1;
            transform: translateY(0) scale(1);
          }
        }
        @keyframes pilotPulseIndicator {
          0%, 100% {
            box-shadow: 0 0 0 0 rgba(0, 242, 254, 0.8);
          }
          50% {
            box-shadow: 0 0 0 10px rgba(0, 242, 254, 0);
          }
        }
        @media (max-width: 600px) {
          .pilot-guide-widget {
            bottom: 14px !important;
            right: 14px !important;
            left: 14px !important;
            width: calc(100vw - 28px) !important;
            max-width: calc(100vw - 28px) !important;
            padding: 1rem !important;
            max-height: 50vh !important;
            overflow-y: auto !important;
            border-radius: 14px !important;
            box-shadow: 0 16px 40px rgba(0, 0, 0, 0.85), 0 0 20px rgba(0, 242, 254, 0.25) !important;
          }
        }
      `}</style>
      <div
        className="pilot-guide-widget"
        style={{
          position: 'fixed',
          bottom: '24px',
          right: '24px',
          zIndex: 9999,
          width: 'min(390px, calc(100vw - 32px))',
          maxWidth: 'calc(100vw - 32px)',
          maxHeight: 'calc(100vh - 48px)',
          overflowY: 'auto',
          WebkitOverflowScrolling: 'touch',
          background: 'rgba(13, 21, 39, 0.94)',
          border: '1.5px solid rgba(0, 242, 254, 0.35)',
          borderRadius: '16px',
          padding: '1.15rem',
          boxShadow: '0 20px 50px rgba(0, 0, 0, 0.8), 0 0 30px rgba(0, 242, 254, 0.2)',
          backdropFilter: 'blur(16px)',
          WebkitBackdropFilter: 'blur(16px)',
          color: '#f8fafc',
          boxSizing: 'border-box',
          animation: 'pilotFadeIn 0.35s cubic-bezier(0.16, 1, 0.3, 1) forwards',
          fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
          pointerEvents: 'auto'
        }}
      >
        {/* Compact Header Bar */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '0.65rem',
            borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
            paddingBottom: '0.55rem'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            <span
              style={{
                display: 'inline-block',
                width: '8px',
                height: '8px',
                borderRadius: '50%',
                background: '#10b981',
                boxShadow: '0 0 8px #10b981',
                animation: 'pilotPulseIndicator 2.2s infinite'
              }}
            />
            <span style={{ fontWeight: 800, fontSize: '0.88rem', color: '#ffffff', letterSpacing: '-0.2px' }}>
              💡 Live Coach Guidance
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
            <span
              style={{
                background: isClient ? 'rgba(59, 130, 246, 0.2)' : 'rgba(139, 92, 246, 0.2)',
                color: isClient ? '#60a5fa' : '#c084fc',
                border: '1px solid ' + (isClient ? 'rgba(59, 130, 246, 0.4)' : 'rgba(139, 92, 246, 0.4)'),
                padding: '0.15rem 0.5rem',
                borderRadius: '999px',
                fontSize: '0.7rem',
                fontWeight: 700
              }}
            >
              {isClient ? 'Client' : 'Freelancer'}
            </span>
            <button
              type="button"
              onClick={() => setState(prev => ({ ...prev, isMinimized: true }))}
              style={{
                background: 'rgba(255, 255, 255, 0.08)',
                border: 'none',
                borderRadius: '6px',
                color: '#cbd5e1',
                cursor: 'pointer',
                padding: '0.3rem',
                display: 'flex',
                alignItems: 'center',
                minWidth: '28px',
                minHeight: '28px',
                justifyContent: 'center'
              }}
              title="Minimize (Esc)"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Role Toggle Tabs */}
        <div
          style={{
            display: 'flex',
            gap: '0.35rem',
            background: 'rgba(0, 0, 0, 0.4)',
            padding: '0.25rem',
            borderRadius: '8px',
            marginBottom: '0.75rem'
          }}
        >
          <button
            type="button"
            onClick={() => handleSelectTour('client')}
            style={{
              flex: 1,
              padding: '0.4rem 0.5rem',
              borderRadius: '6px',
              border: isClient ? '1.5px solid #00f2fe' : '1.5px solid transparent',
              background: isClient ? 'rgba(0, 242, 254, 0.16)' : 'transparent',
              color: isClient ? '#00f2fe' : '#94a3b8',
              fontWeight: 800,
              fontSize: '0.76rem',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '0.3rem',
              minHeight: '32px',
              touchAction: 'manipulation'
            }}
          >
            👤 Client (4)
          </button>
          <button
            type="button"
            onClick={() => handleSelectTour('freelancer')}
            style={{
              flex: 1,
              padding: '0.4rem 0.5rem',
              borderRadius: '6px',
              border: !isClient ? '1.5px solid #c084fc' : '1.5px solid transparent',
              background: !isClient ? 'rgba(192, 132, 252, 0.16)' : 'transparent',
              color: !isClient ? '#c084fc' : '#94a3b8',
              fontWeight: 800,
              fontSize: '0.76rem',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '0.3rem',
              minHeight: '32px',
              touchAction: 'manipulation'
            }}
          >
            💼 Freelancer (5)
          </button>
        </div>

        {/* Step Progress Indicators */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', marginBottom: '0.75rem' }}>
          {steps.map((s) => {
            const isCompleted = s.step < currentStep;
            const isCurrent = s.step === currentStep;
            return (
              <button
                key={s.step}
                type="button"
                onClick={() => {
                  setState(prev => ({
                    ...prev,
                    [isClient ? 'clientStep' : 'freelancerStep']: s.step
                  }));
                }}
                style={{
                  flex: 1,
                  height: '5px',
                  borderRadius: '999px',
                  border: 'none',
                  cursor: 'pointer',
                  padding: 0,
                  background: isCurrent
                    ? '#00f2fe'
                    : isCompleted
                    ? '#10b981'
                    : 'rgba(255, 255, 255, 0.2)',
                  boxShadow: isCurrent ? '0 0 8px #00f2fe' : 'none',
                  transition: 'all 0.25s ease'
                }}
                title={`Step ${s.step}: ${s.title}`}
              />
            );
          })}
        </div>

        {/* Active Step Content */}
        <div style={{ marginBottom: '0.75rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.4rem' }}>
            <div
              style={{
                width: '28px',
                height: '28px',
                borderRadius: '8px',
                background: 'rgba(0, 242, 254, 0.16)',
                color: '#00f2fe',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                border: '1px solid rgba(0, 242, 254, 0.35)',
                flexShrink: 0
              }}
            >
              <StepIcon size={16} />
            </div>
            <div>
              <span style={{ fontSize: '0.7rem', color: '#38bdf8', display: 'block', fontWeight: 700 }}>
                {activeStepData.badge}
              </span>
              <h4 style={{ margin: 0, fontSize: '0.94rem', color: '#ffffff', fontWeight: 800 }}>
                {activeStepData.title}
              </h4>
            </div>
          </div>

          {/* Direct Voice Balloon */}
          <div
            style={{
              background: 'rgba(0, 242, 254, 0.08)',
              border: '1px solid rgba(0, 242, 254, 0.22)',
              borderRadius: '8px',
              padding: '0.55rem 0.7rem',
              marginBottom: '0.65rem',
              fontSize: '0.82rem',
              color: '#f1f5f9',
              lineHeight: 1.45
            }}
          >
            {activeStepData.teacherVoice}
          </div>

          <p style={{ display: 'none' }}>
            {activeStepData.description}
          </p>

          {/* Quick Action Button (Executes action and immediately fades/minimizes) */}
          <button
            type="button"
            onClick={() => handleExecuteAction(activeStepData.actionType)}
            className="btn btn-primary"
            style={{
              width: '100%',
              padding: '0.65rem 0.9rem',
              fontSize: '0.86rem',
              fontWeight: 800,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '0.45rem',
              minHeight: '40px',
              borderRadius: '8px',
              touchAction: 'manipulation',
              boxShadow: '0 4px 15px rgba(0, 242, 254, 0.35)'
            }}
          >
            <Play size={15} /> {activeStepData.actionLabel}
          </button>
        </div>

        {/* Footer Navigation */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
          <button
            type="button"
            onClick={handleRestart}
            style={{
              background: 'transparent',
              border: 'none',
              color: '#94a3b8',
              cursor: 'pointer',
              fontSize: '0.78rem',
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              gap: '0.3rem',
              padding: '0.35rem 0.45rem',
              touchAction: 'manipulation'
            }}
            title="Restart Tour from Step 1"
          >
            <RotateCcw size={13} /> Restart
          </button>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            <button
              type="button"
              onClick={handlePrev}
              disabled={currentStep === 1}
              style={{
                background: 'rgba(255, 255, 255, 0.06)',
                border: '1px solid rgba(255, 255, 255, 0.12)',
                color: currentStep === 1 ? '#64748b' : '#f8fafc',
                cursor: currentStep === 1 ? 'not-allowed' : 'pointer',
                borderRadius: '6px',
                padding: '0.4rem 0.7rem',
                fontSize: '0.78rem',
                display: 'flex',
                alignItems: 'center',
                gap: '0.25rem',
                fontWeight: 700,
                minHeight: '34px',
                touchAction: 'manipulation'
              }}
            >
              <ArrowLeft size={13} /> Back
            </button>

            <button
              type="button"
              onClick={handleNext}
              style={{
                background: currentStep === totalSteps
                  ? 'linear-gradient(135deg, #10b981 0%, #059669 100%)'
                  : 'linear-gradient(135deg, #00f2fe 0%, #38bdf8 100%)',
                border: 'none',
                color: '#070a12',
                cursor: 'pointer',
                borderRadius: '6px',
                padding: '0.4rem 0.85rem',
                fontSize: '0.78rem',
                display: 'flex',
                alignItems: 'center',
                gap: '0.3rem',
                fontWeight: 800,
                boxShadow: '0 0 12px rgba(0, 242, 254, 0.35)',
                minHeight: '34px',
                touchAction: 'manipulation'
              }}
            >
              {currentStep === totalSteps ? 'Finish 🎉' : <>Next <ArrowRight size={13} /></>}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
