import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../services/api';
import toast from 'react-hot-toast';
import { LANGUAGES } from '../../utils/constants';
import { generateUsername } from '../../utils/helpers';
import { getUsername, setUsername as saveUsername } from '../../utils/storage';
import { Sparkles, Dices, ArrowRight, ShieldCheck, Globe } from 'lucide-react';

const CreateRoom = ({ selectedLanguage, onLanguageChange }) => {
  const [name, setName] = useState('');
  const [username, setUsername] = useState(() => getUsername() || generateUsername());
  const [internalLanguage, setInternalLanguage] = useState('javascript');
  const language = selectedLanguage !== undefined ? selectedLanguage : internalLanguage;
  const setLanguage = onLanguageChange || setInternalLanguage;
  const [isInterview, setIsInterview] = useState(false);
  const [isPublic, setIsPublic] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const navigate = useNavigate();

  const handleRandomizeName = () => {
    const newName = generateUsername();
    setUsername(newName);
    toast('Generated new username!', { icon: '🎲' });
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!name.trim()) {
      toast.error('Please enter a room name');
      return;
    }

    setIsLoading(true);
    try {
      saveUsername(username.trim().slice(0, 32) || generateUsername());
      const room = await api.createRoom({ name: name.trim(), language, isInterview, isPublic: isPublic && !isInterview });
      toast.success('Room created successfully! 🎉');
      navigate(`/room/${room.id || room.roomId}`);
    } catch (err) {
      toast.error(err.message || 'Failed to create room via API');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <form onSubmit={handleCreate} style={{ display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>
      <div>
        <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: '0.4rem', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
          Room Name
        </label>
        <input 
          className="input" 
          placeholder="e.g. Distributed Algorithms" 
          value={name} 
          onChange={e => setName(e.target.value)} 
          required 
          autoFocus
        />
      </div>

      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem' }}>
          <label style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
            Your Display Name
          </label>
          <button
            type="button"
            onClick={handleRandomizeName}
            style={{ background: 'transparent', border: 'none', color: 'var(--accent)', fontSize: '0.75rem', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px', padding: 0 }}
            title="Randomize username"
          >
            <Dices size={13} />
            Randomize
          </button>
        </div>
        <input 
          className="input" 
          placeholder="Your Username" 
          value={username} 
          onChange={e => setUsername(e.target.value)} 
          required 
        />
      </div>

      <div>
        <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: '0.5rem', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
          Programming Language
        </label>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '0.5rem' }}>
          {LANGUAGES.map((lang) => {
            const isSelected = language === lang.id;
            return (
              <button
                key={lang.id}
                type="button"
                onClick={() => setLanguage(lang.id)}
                style={{
                  padding: '0.55rem 0.75rem',
                  borderRadius: '6px',
                  background: isSelected ? 'rgba(139, 92, 246, 0.12)' : '#141418',
                  border: isSelected ? '1.5px solid #8b5cf6' : '1px solid var(--border)',
                  color: isSelected ? '#f4f4f5' : 'var(--text-secondary)',
                  fontWeight: isSelected ? 600 : 500,
                  fontSize: '0.82rem',
                  cursor: 'pointer',
                  transition: 'all 0.15s ease',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between'
                }}
              >
                <span>{lang.name}</span>
                <span className={`ref-radio ${isSelected ? 'active' : ''}`} />
              </button>
            );
          })}
        </div>
      </div>

      <div style={{ background: '#141418', border: '1px solid var(--border)', borderRadius: '6px', padding: '0.75rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <ShieldCheck size={16} color="var(--accent)" />
          <div>
            <div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-primary)' }}>Interview Mode</div>
            <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>Focused technical interview environment</div>
          </div>
        </div>
        <input 
          type="checkbox" 
          checked={isInterview} 
          onChange={e => setIsInterview(e.target.checked)} 
          style={{ width: '16px', height: '16px', cursor: 'pointer', accentColor: 'var(--accent)' }}
        />
      </div>

      <div style={{ background: '#141418', border: '1px solid var(--border)', borderRadius: '6px', padding: '0.75rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', opacity: isInterview ? 0.5 : 1 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Globe size={16} color="var(--accent)" />
          <div>
            <div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-primary)' }}>List in Live Rooms</div>
            <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
              {isInterview ? 'Interview rooms are always private' : 'Anyone on the home page can find and join it'}
            </div>
          </div>
        </div>
        <input
          type="checkbox"
          checked={isPublic && !isInterview}
          disabled={isInterview}
          onChange={e => setIsPublic(e.target.checked)}
          aria-label="List this room publicly"
          style={{ width: '16px', height: '16px', cursor: isInterview ? 'not-allowed' : 'pointer', accentColor: 'var(--accent)' }}
        />
      </div>

      <button 
        type="submit" 
        className="btn btn-primary" 
        disabled={isLoading} 
        style={{ padding: '0.7rem', fontSize: '0.9rem', marginTop: '0.2rem', borderRadius: '6px' }}
      >
        {isLoading ? (
          <>
            <span className="spinner" style={{ width: '15px', height: '15px' }} />
            Creating Workspace...
          </>
        ) : (
          <>
            <Sparkles size={15} />
            Create Collaborative Room
            <ArrowRight size={15} />
          </>
        )}
      </button>
    </form>
  );
};

export default CreateRoom;
