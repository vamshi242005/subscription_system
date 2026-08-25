import { useState, useEffect } from 'react';
import './App.css';

const API_URL = 'http://localhost:5000/api';

function App() {
  const [users, setUsers] = useState([]);
  const [selectedUserId, setSelectedUserId] = useState('');
  const [activeSub, setActiveSub] = useState(null);
  const [activeSubSource, setActiveSubSource] = useState('');
  const [history, setHistory] = useState([]);
  const [logs, setLogs] = useState([]);
  
  // Form states
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [simulateConcurrency, setSimulateConcurrency] = useState(false);
  
  // Status states
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState(null); // { text, type: 'success' | 'error' | 'warning' }
  const [concurrencyResults, setConcurrencyResults] = useState(null);

  // Load users and logs on mount
  useEffect(() => {
    fetchUsers();
    fetchLogs();
    
    // Set default dates to today and 30 days from now
    const today = new Date().toISOString().split('T')[0];
    const nextMonth = new Date();
    nextMonth.setDate(nextMonth.getDate() + 30);
    const nextMonthStr = nextMonth.toISOString().split('T')[0];
    
    setStartDate(today);
    setEndDate(nextMonthStr);

    // Auto-refresh logs every 5 seconds
    const interval = setInterval(fetchLogs, 5000);
    return () => clearInterval(interval);
  }, []);

  // Fetch active subscription and history when user changes
  useEffect(() => {
    if (selectedUserId) {
      fetchActiveSubscription(selectedUserId);
      fetchSubscriptionHistory(selectedUserId);
    } else {
      setActiveSub(null);
      setActiveSubSource('');
      setHistory([]);
    }
    setMessage(null);
    setConcurrencyResults(null);
  }, [selectedUserId]);

  const fetchUsers = async () => {
    try {
      const res = await fetch(`${API_URL}/users`);
      const data = await res.json();
      setUsers(data);
      if (data.length > 0) {
        setSelectedUserId(data[0].id);
      }
    } catch (err) {
      showMsg('Failed to load users from backend. Is the server running?', 'error');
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

  const fetchActiveSubscription = async (userId) => {
    try {
      const res = await fetch(`${API_URL}/users/${userId}/active`);
      const data = await res.json();
      setActiveSub(data.subscription);
      setActiveSubSource(data.source);
    } catch (err) {
      console.error('Failed to fetch active subscription:', err);
    }
  };

  const fetchSubscriptionHistory = async (userId) => {
    try {
      const res = await fetch(`${API_URL}/users/${userId}/subscriptions`);
      const data = await res.json();
      setHistory(data);
    } catch (err) {
      console.error('Failed to fetch subscription history:', err);
    }
  };

  const showMsg = (text, type = 'success') => {
    setMessage({ text, type });
  };

  const handleSubscribe = async (e) => {
    e.preventDefault();
    if (!selectedUserId) {
      showMsg('Please select a user first', 'error');
      return;
    }
    if (!startDate || !endDate) {
      showMsg('Please select both start and end dates', 'error');
      return;
    }

    setLoading(true);
    setMessage(null);
    setConcurrencyResults(null);

    const payload = {
      userId: selectedUserId,
      startDate,
      endDate,
    };

    if (simulateConcurrency) {
      // Send two requests at the exact same millisecond
      showMsg('Simulating simultaneous requests...', 'warning');
      try {
        const makeReq = async (reqId) => {
          const res = await fetch(`${API_URL}/subscriptions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const data = await res.json();
          return { reqId, status: res.status, data };
        };

        const [res1, res2] = await Promise.all([makeReq(1), makeReq(2)]);
        
        setConcurrencyResults([res1, res2]);
        setLoading(false);
        
        // Find if one succeeded and one failed (which is what we expect for lock handling)
        const successReq = [res1, res2].find(r => r.status === 201);
        const lockReq = [res1, res2].find(r => r.status === 429);
        const overlapReq = [res1, res2].find(r => r.status === 409);

        if (successReq && lockReq) {
          showMsg('Success & Lock: One request was created successfully. The concurrent request was blocked by the Redis distributed lock!', 'success');
        } else if (successReq && overlapReq) {
          showMsg('Success & Overlap: One succeeded. The second was blocked by the database overlap transaction checks.', 'success');
        } else if (successReq) {
          showMsg('Success: Subscription created. Note: Concurrency might have resolved serially.', 'success');
        } else {
          showMsg('Both requests failed or returned non-200. Check concurrency results below.', 'error');
        }

        // Refresh views
        fetchActiveSubscription(selectedUserId);
        fetchSubscriptionHistory(selectedUserId);
        fetchLogs();

      } catch (err) {
        showMsg(`Network error during concurrency simulation: ${err.message}`, 'error');
        setLoading(false);
      }
    } else {
      // Normal single request
      try {
        const res = await fetch(`${API_URL}/subscriptions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        setLoading(false);
        
        if (res.ok) {
          showMsg(data.message || 'Subscription created successfully!', 'success');
          fetchActiveSubscription(selectedUserId);
          fetchSubscriptionHistory(selectedUserId);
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

  return (
    <div className="container">
      <header className="app-header">
        <h1>Subscription System</h1>
        <p className="app-subtitle">Full-Stack Concurrency-Safe System with PostgreSQL Locking, Redis Caching, and MongoDB Auditing</p>
      </header>

      <div className="grid-main">
        {/* LEFT COLUMN: Controls & Form */}
        <div className="card-column">
          {/* User selector */}
          <div className="card card-user">
            <h2>1. Select User</h2>
            <div className="form-group">
              <label>Choose a test account:</label>
              <select 
                value={selectedUserId} 
                onChange={(e) => setSelectedUserId(e.target.value)}
                className="form-control"
              >
                <option value="">-- Select User --</option>
                {users.map(u => (
                  <option key={u.id} value={u.id}>{u.name} ({u.email})</option>
                ))}
              </select>
            </div>
          </div>

          {/* Active Subscription Status */}
          <div className="card card-status">
            <div className="card-header-flex">
              <h2>2. Active Subscription</h2>
              {selectedUserId && (
                <button 
                  onClick={() => fetchActiveSubscription(selectedUserId)}
                  className="btn btn-secondary btn-sm"
                  title="Verify Redis Caching by clicking multiple times"
                >
                  Refresh Status
                </button>
              )}
            </div>
            
            {selectedUserId ? (
              activeSub ? (
                <div className="status-box active">
                  <div className="status-title">ACTIVE PLAN</div>
                  <div className="status-dates">
                    <strong>{activeSub.start_date}</strong> to <strong>{activeSub.end_date}</strong>
                  </div>
                  <div className="status-meta">
                    Created on {new Date(activeSub.created_at).toLocaleString()}
                  </div>
                  <div className={`cache-indicator ${activeSubSource}`}>
                    Checked via: <strong>{activeSubSource.toUpperCase()}</strong>
                    <span className="cache-info">
                      {activeSubSource === 'cache' 
                        ? ' (Loaded instantly from Redis cache. PostgreSQL database was not hit.)' 
                        : ' (Loaded from PostgreSQL. Redis cache has been populated.)'
                      }
                    </span>
                  </div>
                </div>
              ) : (
                <div className="status-box inactive">
                  <div className="status-title">NO ACTIVE SUBSCRIPTION</div>
                  <p>User is not currently subscribed to any plan.</p>
                  <div className={`cache-indicator ${activeSubSource}`}>
                    Checked via: <strong>{activeSubSource.toUpperCase()}</strong>
                  </div>
                </div>
              )
            ) : (
              <p className="placeholder-text">Please select a user to check active status.</p>
            )}
          </div>

          {/* Subscription Creation Form */}
          <div className="card card-form">
            <h2>3. Create Subscription</h2>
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
                  <span className="checkbox-sub">Fires 2 duplicate requests at the exact same millisecond to test Redis/Postgres locking.</span>
                </label>
              </div>

              <button 
                type="submit" 
                className={`btn btn-primary btn-block ${loading ? 'loading' : ''}`}
                disabled={loading || !selectedUserId}
              >
                {loading ? 'Processing...' : 'Subscribe'}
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
            <h2>Subscription History (PostgreSQL)</h2>
            {selectedUserId ? (
              history.length > 0 ? (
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
                <p className="placeholder-text">No subscription history found for this user.</p>
              )
            ) : (
              <p className="placeholder-text">Select a user to view subscription history.</p>
            )}
          </div>

          {/* MongoDB Audit Logs */}
          <div className="card card-logs">
            <div className="card-header-flex">
              <h2>MongoDB Audit Trails</h2>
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
