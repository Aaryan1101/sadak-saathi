(function () {
  'use strict';

  const PASSWORD_KEY = 'sadakSaathi:adminPassword';
  const loginCard = document.getElementById('login-card');
  const loginForm = document.getElementById('login-form');
  const passwordInput = document.getElementById('admin-password');
  const loginMessage = document.getElementById('login-message');
  const dashboard = document.getElementById('dashboard');
  const rows = document.getElementById('complaint-rows');
  const adminMessage = document.getElementById('admin-message');
  const logoutButton = document.getElementById('logout-button');

  function showLogin() {
    loginCard.hidden = false;
    dashboard.hidden = true;
    logoutButton.hidden = true;
  }

  function showDashboard() {
    loginCard.hidden = true;
    dashboard.hidden = false;
    logoutButton.hidden = false;
  }

  function formatDate(value) {
    return new Date(value).toLocaleString('en-IN');
  }

  function textCell(value) {
    const cell = document.createElement('td');
    cell.textContent = value;
    return cell;
  }

  function renderComplaints(complaints) {
    rows.replaceChildren();
    if (!complaints.length) {
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 8;
      cell.textContent = 'No complaints have been submitted yet.';
      row.appendChild(cell);
      rows.appendChild(row);
      return;
    }

    complaints.forEach((complaint) => {
      const row = document.createElement('tr');

      const idCell = document.createElement('td');
      const idLink = document.createElement('a');
      idLink.href = `/status?id=${encodeURIComponent(complaint.id)}`;
      idLink.textContent = complaint.id;
      idCell.appendChild(idLink);
      row.append(idCell, textCell(complaint.category), textCell(complaint.severity));

      const landmarkCell = textCell(complaint.landmark || 'Not provided');
      if (typeof complaint.lat === 'number' && typeof complaint.lng === 'number') {
        const gps = document.createElement('div');
        gps.className = 'help';
        gps.textContent = `${complaint.lat}, ${complaint.lng}`;
        landmarkCell.appendChild(gps);
      }
      row.appendChild(landmarkCell);
      row.appendChild(textCell(complaint.status));
      row.appendChild(textCell(formatDate(complaint.createdAt)));

      const photoCell = document.createElement('td');
      if (complaint.photo) {
        const image = document.createElement('img');
        image.className = 'thumbnail';
        image.src = complaint.photo;
        image.alt = `Photo for ${complaint.id}`;
        photoCell.appendChild(image);
      } else {
        photoCell.textContent = 'None';
      }
      row.appendChild(photoCell);

      const updateCell = document.createElement('td');
      const updateForm = document.createElement('form');
      updateForm.className = 'row-form';

      const statusSelect = document.createElement('select');
      statusSelect.setAttribute('aria-label', `Status for ${complaint.id}`);
      ['Pending', 'In review', 'Resolved', 'Rejected'].forEach((status) => {
        const option = document.createElement('option');
        option.value = status;
        option.textContent = status;
        option.selected = status === complaint.status;
        statusSelect.appendChild(option);
      });

      const noteInput = document.createElement('input');
      noteInput.type = 'text';
      noteInput.maxLength = 500;
      noteInput.value = complaint.adminNote || '';
      noteInput.placeholder = 'Admin note';
      noteInput.setAttribute('aria-label', `Admin note for ${complaint.id}`);

      const saveButton = document.createElement('button');
      saveButton.type = 'submit';
      saveButton.className = 'button button-primary';
      saveButton.textContent = 'Save update';

      const rowMessage = document.createElement('p');
      rowMessage.className = 'row-message';
      rowMessage.setAttribute('role', 'status');

      updateForm.append(statusSelect, noteInput, saveButton, rowMessage);
      updateForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        saveButton.disabled = true;
        rowMessage.textContent = 'Saving…';
        try {
          const response = await fetch(`/api/admin/complaints/${encodeURIComponent(complaint.id)}`, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              'x-admin-password': sessionStorage.getItem(PASSWORD_KEY) || '',
            },
            body: JSON.stringify({ status: statusSelect.value, adminNote: noteInput.value }),
          });
          const data = await response.json().catch(() => ({}));
          if (!response.ok) {
            if (response.status === 401) {
              sessionStorage.removeItem(PASSWORD_KEY);
              showLogin();
            }
            throw new Error(data.error || 'Could not save the update.');
          }
          row.cells[4].textContent = data.complaint.status;
          rowMessage.textContent = 'Saved. Citizen status updated.';
          adminMessage.textContent = `Updated ${complaint.id}.`;
        } catch (error) {
          rowMessage.textContent = error.message;
        } finally {
          saveButton.disabled = false;
        }
      });

      updateCell.appendChild(updateForm);
      row.appendChild(updateCell);
      rows.appendChild(row);
    });
  }

  async function loadComplaints(password) {
    const response = await fetch('/api/admin/complaints', {
      headers: { 'x-admin-password': password },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not load complaints.');
    renderComplaints(data.complaints);
    adminMessage.textContent = `${data.complaints.length} complaint${data.complaints.length === 1 ? '' : 's'} shown.`;
  }

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    loginMessage.textContent = 'Logging in…';
    try {
      const password = passwordInput.value;
      await loadComplaints(password);
      sessionStorage.setItem(PASSWORD_KEY, password);
      passwordInput.value = '';
      loginMessage.textContent = '';
      showDashboard();
    } catch (error) {
      loginMessage.textContent = error.message;
    }
  });

  logoutButton.addEventListener('click', () => {
    sessionStorage.removeItem(PASSWORD_KEY);
    rows.replaceChildren();
    showLogin();
    passwordInput.focus();
  });

  const savedPassword = sessionStorage.getItem(PASSWORD_KEY);
  if (savedPassword) {
    loadComplaints(savedPassword)
      .then(showDashboard)
      .catch(() => {
        sessionStorage.removeItem(PASSWORD_KEY);
        showLogin();
      });
  }
})();
