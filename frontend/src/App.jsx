import { useState, useEffect } from 'react';
import './App.css';

const API_URL = 'http://localhost:5000/api';

function App() {
  // Auth state
  const [user, setUser] = useState(null); // { id, name, email }
  const [token, setToken] = useState(localStorage.getItem('jwt_token') || '');
  const [authMode, setAuthMode] = useState('login'); // 'login' | 'register' | 'demo'
  
  // Auth Form State
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [nameInput, setNameInput] = useState('');

  // Demo user list
  const [demoUsers, setDemoUsers] = useState([]);
  
  // Dashboard state
  const [activeSub, setActiveSub] = useState(null);
  const [activeSubSource, setActiveSubSource] = useState('');
  const [history, setHistory] = useState([]);
  const [logs, setLogs] = useState([]);
  
  // Create Subscription Form states
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [simulateConcurrency, setSimulateConcurrency] = useState(false);
  
  // Status states
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState(null); // { text, type: 'success' | 'error' | 'warning' }
  const [concurrencyResults, setConcurrencyResults] = useState(null);

  // Initialize and load public data
  useEffect(() => {
    fetchDemoUsers();
    fetchLogs();
    
    // Set default dates
    const today = new Date().toISOString().split('T')[0];
    const nextMonth = new Date();
    nextMonth.setDate(nextMonth.getDate() + 30);
    const nextMonthStr = nextMonth.toISOString().split('T')[0];
    setStartDate(today);
    setEndDate(nextMonthStr);

    // Auto-refresh audit logs
    const interval = setInterval(fetchLogs, 5000);
    return () => clearInterval(interval);
  }, []);

  // Fetch data when authenticated user/token changes
  useEffect(() => {
    if (token) {
      localStorage.setItem('jwt_token', token);
      fetchActiveSubscription();
      fetchSubscriptionHistory();
    } else {
      localStorage.removeItem('jwt_token');
      setUser(null);
      setActiveSub(null);
      setActiveSubSource('');
      setHistory([]);
    }
    setMessage(null);
    setConcurrencyResults(null);
  }, [token]);

  const fetchDemoUsers = async () => {
    try {
      const res = await fetch(`${API_URL}/users`);
      const data = await res.json();
      setDemoUsers(data);
    } catch (err) {
      console.error('Failed to fetch demo users:', err);
    }
  };

  const fetchLogs = async () => {
    try {
      const res = await fetch(`${API_URL}/logs`);
      const data = await res.json();
      setLogs(data);
    } catch (err) {
      console.error('Failed to load audit logs:', err);
    }
  };

  const fetchActiveSubscription = async () => {
    try {
      const res = await fetch(`${API_URL}/subscriptions/active`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (res.status === 401) {
        logout();
        return;
      }
      const data = await res.json();
      setActiveSub(data.subscription);
      setActiveSubSource(data.source);
    } catch (err) {
      console.error('Failed to fetch active subscription:', err);
    }
  };

  const fetchSubscriptionHistory = async () => {
    try {
      const res = await fetch(`${API_URL}/subscriptions`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (res.status === 401) {
        logout();
        return;
      }
      const data = await res.json();
      setHistory(data);
    } catch (err) {
      console.error('Failed to fetch subscription history:', err);
    }
  };

  const showMsg = (text, type = 'success') => {
    setMessage({ text, type });
  };

  const handleRegister = async (e) => {
    e.preventDefault();
    setLoading(true);
    setMessage(null);
    try {
      const res = await fetch(`${API_URL}/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: nameInput, email: emailInput, password: passwordInput })
      });
      const data = await res.json();
      setLoading(false);
      if (res.ok) {
        setUser(data.user);
        setToken(data.token);
        showMsg('Registration successful!', 'success');
      } else {
        showMsg(data.error || 'Registration failed', 'error');
      }
    } catch (err) {
      showMsg('Network error during registration.', 'error');
      setLoading(false);
    }
  };

  const handleLogin = async (e) => {
    if (e) e.preventDefault();
    setLoading(true);
    setMessage(null);
    try {
      const res = await fetch(`${API_URL}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: emailInput, password: passwordInput })
      });
      const data = await res.json();
      setLoading(false);
      if (res.ok) {
        setUser(data.user);
        setToken(data.token);
        showMsg(`Welcome back, ${data.user.name}!`, 'success');
      } else {
        showMsg(data.error || 'Login failed', 'error');
      }
    } catch (err) {
      showMsg('Network error during login.', 'error');
      setLoading(false);
    }
  };

  const loginAsDemoUser = async (email, name) => {
    setLoading(true);
    setMessage(null);
    try {
      const res = await fetch(`${API_URL}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: 'password123' })
      });
      const data = await res.json();
      setLoading(false);
      if (res.ok) {
        setUser(data.user);
        setToken(data.token);
        showMsg(`Logged in as ${name} (Demo Mode)`, 'success');
      } else {
        showMsg(data.error || 'Demo login failed', 'error');
      }
    } catch (err) {
      showMsg('Network error connecting to backend.', 'error');
      setLoading(false);
    }
  };

  const logout = () => {
    setToken('');
    setUser(null);
    localStorage.removeItem('jwt_token');
  };

  const handleSubscribe = async (e) => {
    e.preventDefault();
    if (!token) {
      showMsg('You must be logged in to subscribe.', 'error');
      return;
    }

    setLoading(true);
    setMessage(null);
    setConcurrencyResults(null);

    const payload = { startDate, endDate };

    if (simulateConcurrency) {
      showMsg('Simulating simultaneous requests...', 'warning');
      try {
        const makeReq = async (reqId) => {
          const res = await fetch(`${API_URL}/subscriptions`, {
            method: 'POST',
            headers: { 
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify(payload),
          });
          const data = await res.json();
          return { reqId, status: res.status, data };
        };

        // Fire 2 parallel API requests
        const [res1, res2] = await Promise.all([makeReq(1), makeReq(2)]);
        
        setConcurrencyResults([res1, res2]);
        setLoading(false);
        
        const successReq = [res1, res2].find(r => r.status === 201);
        const lockReq = [res1, res2].find(r => r.status === 429);
        const overlapReq = [res1, res2].find(r => r.status === 409);

        if (successReq && lockReq) {
          showMsg('Success & Lock: One request created the subscription. The concurrent duplicate request was blocked by the Redis distributed lock!', 'success');
        } else if (successReq && overlapReq) {
          showMsg('Success & Overlap: One succeeded. The second transaction was aborted by database overlap row-locking validations.', 'success');
        } else if (successReq) {
          showMsg('Success: Subscription created. Note: Request serialization occurred.', 'success');
        } else {
          showMsg('Both concurrent requests were rejected. See transaction results below.', 'error');
        }

        fetchActiveSubscription();
        fetchSubscriptionHistory();
        fetchLogs();
      } catch (err) {
        showMsg(`Network error during concurrency simulation: ${err.message}`, 'error');
        setLoading(false);
      }
    } else {
      // Normal creation request
      try {
        const res = await fetch(`${API_URL}/subscriptions`, {
          method: 'POST',
          headers: { 
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
          },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        setLoading(false);
        
        if (res.ok) {
          showMsg(data.message || 'Subscription created successfully!', 'success');
          fetchActiveSubscription();
          fetchSubscriptionHistory();
          fetchLogs();
        } else {
          showMsg(data.error || 'Failed to create subscription', 'error');
        }
      } catch (err) {
        showMsg(`Network error: ${err.message}`, 'error');
        setLoading(false);
      }
    }
  };

  const getStatusBadgeClass = (status) => {
    switch (status) {
      case 'SUCCESS': return 'badge badge-success';
      case 'FAILED': return 'badge badge-danger';
      case 'PENDING': return 'badge badge-warning';
      default: return 'badge badge-secondary';
    }
  };

  // RENDER AUTHENTICATION VIEW IF NOT LOGGED IN
  if (!token) {
    return (
      <div className="container">
        <header className="app-header">
          <h1>Subscription System</h1>
          <p className="app-subtitle">Secure & Concurrency-Safe MERN + SQL Subscription Portal</p>
        </header>

        <div className="auth-box-wrapper">
          <div className="card auth-card">
            <div className="auth-tabs">
              <button 
                className={`auth-tab-btn ${authMode === 'login' ? 'active' : ''}`}
                onClick={() => setAuthMode('login')}
              >
                Log In
              </button>
              <button 
                className={`auth-tab-btn ${authMode === 'register' ? 'active' : ''}`}
                onClick={() => setAuthMode('register')}
              >
                Sign Up
              </button>
              <button 
                className={`auth-tab-btn ${authMode === 'demo' ? 'active' : ''}`}
                onClick={() => setAuthMode('demo')}
              >
                Demo Accounts
              </button>
            </div>

            {authMode === 'login' && (
              <form onSubmit={handleLogin} className="auth-form">
                <h2>Account Login</h2>
                <div className="form-group">
                  <label>Email Address:</label>
                  <input 
                    type="email" 
                    className="form-control"
                    placeholder="Enter email"
                    value={emailInput}
                    onChange={(e) => setEmailInput(e.target.value)}
                    required
                  />
                </div>
                <div className="form-group">
                  <label>Password:</label>
                  <input 
                    type="password" 
                    className="form-control"
                    placeholder="Enter password"
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    required
                  />
                </div>
                <button type="submit" className="btn btn-primary btn-block" disabled={loading}>
                  {loading ? 'Logging in...' : 'Log In'}
                </button>
              </form>
            )}

            {authMode === 'register' && (
              <form onSubmit={handleRegister} className="auth-form">
                <h2>Create Account</h2>
                <div className="form-group">
                  <label>Name:</label>
                  <input 
                    type="text" 
                    className="form-control"
                    placeholder="Full Name"
                    value={nameInput}
                    onChange={(e) => setNameInput(e.target.value)}
                    required
                  />
                </div>
                <div className="form-group">
                  <label>Email Address:</label>
                  <input 
                    type="email" 
                    className="form-control"
                    placeholder="name@example.com"
                    value={emailInput}
                    onChange={(e) => setEmailInput(e.target.value)}
                    required
                  />
                </div>
                <div className="form-group">
                  <label>Password (min 6 chars):</label>
                  <input 
                    type="password" 
                    className="form-control"
                    placeholder="Create Password"
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    required
                  />
                </div>
                <button type="submit" className="btn btn-primary btn-block" disabled={loading}>
                  {loading ? 'Creating account...' : 'Sign Up'}
                </button>
              </form>
            )}

            {authMode === 'demo' && (
              <div className="demo-accounts-view">
                <h2>Seeded Demo Logins</h2>
                <p className="sub-description">Select an account below. Password `password123` will be verified via bcrypt and a JWT token will be generated.</p>
                <div className="demo-users-list">
                  {demoUsers.map(u => (
                    <button 
                      key={u.id}
                      onClick={() => loginAsDemoUser(u.email, u.name)}
                      className="btn btn-secondary btn-demo-user"
                      disabled={loading}
                    >
                      <span className="demo-name">{u.name}</span>
                      <span className="demo-email">{u.email}</span>
                    </button>
                  ))}
                  {demoUsers.length === 0 && <p className="placeholder-text">Loading seeded users...</p>}
                </div>
              </div>
            )}

            {message && (
              <div className={`alert alert-${message.type}`} style={{ marginTop: '1rem' }}>
                {message.text}
              </div>
            )}
          </div>
        </div>

        {/* BOTTOM: MongoDB logs for public inspection */}
        <div className="card card-logs" style={{ marginTop: '2rem' }}>
          <div className="card-header-flex">
            <h2>MongoDB Audit Trails (Active Logs Monitor)</h2>
            <button onClick={fetchLogs} className="btn btn-secondary btn-sm">Refresh Logs</button>
          </div>
          <div className="logs-container">
            {logs.map(log => (
              <div key={log._id} className="log-row">
                <div className="log-header">
                  <span className="log-timestamp">{new Date(log.timestamp).toLocaleTimeString()}</span>
                  <span className="log-user">User #{log.userId}</span>
                  <span className="log-action bold">{log.action}</span>
                  <span className={getStatusBadgeClass(log.status)}>{log.status}</span>
                </div>
                <div className="log-body">
                  {log.startDate && `Dates: ${log.startDate.split('T')[0]} to ${log.endDate.split('T')[0]}`}
                  {log.reason && ` | Reason: ${log.reason}`}
                  {log.details && (
                    <div className="log-details">
                      <pre>{JSON.stringify(log.details)}</pre>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // PORTAL VIEW (AUTHENTICATED)
  return (
    <div className="container">
      <header className="app-header header-authenticated">
        <div>
          <h1>Subscription System</h1>
          <p className="app-subtitle">Welcome back, <strong>{user?.name || 'Authenticated User'}</strong> ({user?.email})</p>
        </div>
        <button onClick={logout} className="btn btn-secondary">Log Out</button>
      </header>

      <div className="grid-main">
        {/* LEFT COLUMN: Controls & Form */}
        <div className="card-column">
          {/* Active Subscription Status */}
          <div className="card card-status">
            <div className="card-header-flex">
              <h2>Active Subscription Status</h2>
              <button 
                onClick={fetchActiveSubscription}
                className="btn btn-secondary btn-sm"
                title="Refresh Cache"
              >
                Refresh Check
              </button>
            </div>
            
            {activeSub ? (
              <div className="status-box active">
                <div className="status-title">ACTIVE SUBSCRIPTION</div>
                <div className="status-dates">
                  <strong>{activeSub.start_date}</strong> to <strong>{activeSub.end_date}</strong>
                </div>
                <div className="status-meta">
                  Created on {new Date(activeSub.created_at).toLocaleString()}
                </div>
                <div className={`cache-indicator ${activeSubSource}`}>
                  DataSource: <strong>{activeSubSource.toUpperCase()}</strong>
                  <span className="cache-info">
                    {activeSubSource === 'cache' 
                      ? ' (Loaded instantly from Redis. 0 database operations performed.)' 
                      : ' (Loaded from PostgreSQL database. Redis cache has been updated.)'
                    }
                  </span>
                </div>
              </div>
            ) : (
              <div className="status-box inactive">
                <div className="status-title">NO ACTIVE SUBSCRIPTION</div>
                <p>You do not have an active subscription plan right now.</p>
                {activeSubSource && (
                  <div className={`cache-indicator ${activeSubSource}`}>
                    DataSource: <strong>{activeSubSource.toUpperCase()}</strong>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Subscription Creation Form */}
          <div className="card card-form">
            <h2>Subscribe to Service</h2>
            <form onSubmit={handleSubscribe}>
              <div className="form-group-row">
                <div className="form-group">
                  <label htmlFor="startDate">Start Date:</label>
                  <input 
                    type="date" 
                    id="startDate"
                    value={startDate} 
                    onChange={(e) => setStartDate(e.target.value)} 
                    className="form-control"
                    required
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="endDate">End Date:</label>
                  <input 
                    type="date" 
                    id="endDate"
                    value={endDate} 
                    onChange={(e) => setEndDate(e.target.value)} 
                    className="form-control"
                    required
                  />
                </div>
              </div>

              <div className="form-checkbox">
                <input 
                  type="checkbox" 
                  id="concurrencyCheck" 
                  checked={simulateConcurrency}
                  onChange={(e) => setSimulateConcurrency(e.target.checked)}
                />
                <label htmlFor="concurrencyCheck">
                  <strong>Simulate Concurrent Requests</strong>
                  <span className="checkbox-sub">Fires 2 duplicate requests at the exact same millisecond to test rate limiters and concurrency locks.</span>
                </label>
              </div>

              <button 
                type="submit" 
                className={`btn btn-primary btn-block ${loading ? 'loading' : ''}`}
                disabled={loading}
              >
                {loading ? 'Processing...' : 'Subscribe Now'}
              </button>
            </form>

            {message && (
              <div className={`alert alert-${message.type}`}>
                {message.text}
              </div>
            )}
          </div>
        </div>

        {/* RIGHT COLUMN: History & Concurrency results */}
        <div className="card-column">
          {/* Concurrency results box */}
          {concurrencyResults && (
            <div className="card card-concurrency">
              <h2>Concurrency Simulation Output</h2>
              <div className="concurrency-grid">
                {concurrencyResults.map(res => (
                  <div key={res.reqId} className={`concurrency-item status-${res.status}`}>
                    <h3>Request #{res.reqId}</h3>
                    <div className="item-row">
                      <span>HTTP Code:</span>
                      <span className="bold">{res.status}</span>
                    </div>
                    <pre className="response-pre">
                      {JSON.stringify(res.data, null, 2)}
                    </pre>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Subscription history list */}
          <div className="card card-history">
            <h2>Your Subscription History (PostgreSQL)</h2>
            {history.length > 0 ? (
              <div className="table-responsive">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Start Date</th>
                      <th>End Date</th>
                      <th>Created At</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.map(h => (
                      <tr key={h.id}>
                        <td className="bold">{h.start_date}</td>
                        <td className="bold">{h.end_date}</td>
                        <td>{new Date(h.created_at).toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="placeholder-text">You have no subscription history recorded in the database.</p>
            )}
          </div>

          {/* MongoDB Audit Logs */}
          <div className="card card-logs">
            <div className="card-header-flex">
              <h2>MongoDB Audit Trails (Global Logs)</h2>
              <button onClick={fetchLogs} className="btn btn-secondary btn-sm">
                Refresh Logs
              </button>
            </div>
            <div className="logs-container">
              {logs.length > 0 ? (
                logs.map(log => (
                  <div key={log._id} className="log-row">
                    <div className="log-header">
                      <span className="log-timestamp">{new Date(log.timestamp).toLocaleTimeString()}</span>
                      <span className="log-user">User #{log.userId}</span>
                      <span className="log-action bold">{log.action}</span>
                      <span className={getStatusBadgeClass(log.status)}>{log.status}</span>
                    </div>
                    <div className="log-body">
                      {log.startDate && `Dates: ${log.startDate.split('T')[0]} to ${log.endDate.split('T')[0]}`}
                      {log.reason && ` | Reason: ${log.reason}`}
                      {log.details && (
                        <div className="log-details">
                          <pre>{JSON.stringify(log.details)}</pre>
                        </div>
                      )}
                    </div>
                  </div>
                ))
              ) : (
                <p className="placeholder-text">No audit logs recorded yet.</p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default App;
