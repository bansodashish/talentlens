import React from 'react';
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ScreeningResult from './ScreeningResult';
import api from '../utils/api';

jest.mock('../utils/api', () => ({ get: jest.fn(), patch: jest.fn() }));

const renderResult = recommendation => {
  api.get.mockResolvedValue({ data: { screening: {
    name: 'Test Candidate', currentRole: 'Demand Planner', jobTitle: 'DevOps Engineer', recommendation,
    summary: 'Built production infrastructure. The scope of delivery needs clarification.',
    strengths: ['Kubernetes'], gaps: ['GitLab'],
    assessment: {
      requirements: [
        { requirement: 'Kubernetes', fit: 'strong', evidence: 'Built Kubernetes platforms', evidenceSource: 'cv_excerpt' },
        { requirement: 'Personal details', fit: 'strong', evidence: 'Contact test@example.com', evidenceSource: 'cv_excerpt' },
        { requirement: 'GitLab', fit: 'not_met', evidence: 'No GitLab evidence', evidenceSource: 'generated_fallback' },
      ],
      reasons: [{ claim: 'Kubernetes', evidence: 'Built Kubernetes platforms', evidenceSource: 'cv_excerpt' }],
      useCases: [{ capability: 'Deployment', useCase: 'Manage production deployments' }],
      interviewQuestions: [{ question: 'How did you use GitLab?' }],
    },
  } } });
  render(<MemoryRouter initialEntries={['/results/1']}><Routes><Route path="/results/:screeningId" element={<ScreeningResult />} /></Routes></MemoryRouter>);
};

test.each(['Strong Hire', 'Consider', 'Reject'])('%s shows the full analysis immediately', async recommendation => {
  renderResult(recommendation);
  await waitFor(() => expect(screen.getByText('Test Candidate')).toBeInTheDocument());
  expect(screen.queryByText('Demand Planner')).not.toBeInTheDocument();
  expect(screen.getByText('DevOps Engineer')).toBeInTheDocument();
  expect(screen.getAllByText(recommendation).length).toBeGreaterThan(0);
  expect(screen.getByText('Built production infrastructure. The scope of delivery needs clarification.')).toBeInTheDocument();
  expect(screen.queryByText('Strengths')).not.toBeInTheDocument();
  expect(screen.queryByText('Areas to clarify')).not.toBeInTheDocument();
  expect(screen.getByText('CV excerpt: "Built Kubernetes platforms"')).toBeInTheDocument();
  expect(screen.getByText('Areas to clarify: GitLab.')).toBeInTheDocument();
  expect(screen.getByText('Interview follow-up: How did you use GitLab?')).toBeInTheDocument();
  expect(screen.getAllByText('Built Kubernetes platforms')).toHaveLength(2);
  expect(screen.getByText('No GitLab evidence')).toBeInTheDocument();
  expect(screen.getByText('Manage production deployments')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Key reasons behind our assessment' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Potential value to company' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Requirement by requirement' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Ask at interview' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Explore Full Screening Analysis/i })).not.toBeInTheDocument();
});

test('handles a saved assessment without CV excerpts or strength and gap lists', async () => {
  api.get.mockResolvedValue({ data: { screening: {
    name: 'Another Candidate', jobTitle: 'Engineer', recommendation: 'Consider',
    strengths: [], gaps: [], assessment: { requirements: [{ requirement: 'Automation', fit: null }], reasons: [{ claim: 'Platform experience' }] },
  } } });
  render(<MemoryRouter initialEntries={['/results/2']}><Routes><Route path="/results/:screeningId" element={<ScreeningResult />} /></Routes></MemoryRouter>);
  await waitFor(() => expect(screen.getByText('Another Candidate')).toBeInTheDocument());
  expect(screen.queryByText('CV evidence')).not.toBeInTheDocument();
  expect(screen.getByText('Platform experience')).toBeInTheDocument();
  expect(screen.getAllByText('Automation').length).toBeGreaterThan(0);
  expect(screen.getByText('Not assessed')).toBeInTheDocument();
  expect(screen.getByText('No role-specific use cases were captured.')).toBeInTheDocument();
});

test('warns when saved evidence was unreadable', async () => {
  api.get.mockResolvedValue({ data: { screening: { name: 'Candidate', unreliableEvidence: true, assessment: {} } } });
  render(<MemoryRouter initialEntries={['/results/2']}><Routes><Route path="/results/:screeningId" element={<ScreeningResult />} /></Routes></MemoryRouter>);
  expect(await screen.findByRole('alert')).toHaveTextContent('assessment may be unreliable');
});

test.each([
  ['openai', false, 'OpenAI'],
  ['local', false, 'Local'],
  ['local', true, 'Local'],
  [undefined, false, 'Unknown'],
])('shows the actual screening mode and fallback warning', async (screeningProvider, openaiFallback, label) => {
  api.get.mockResolvedValue({ data: { screening: { name: 'Candidate', screeningProvider, openaiFallback, assessment: {} } } });
  render(<MemoryRouter initialEntries={['/results/2']}><Routes><Route path="/results/:screeningId" element={<ScreeningResult />} /></Routes></MemoryRouter>);
  expect(await screen.findByText(`Screening mode: ${label}`)).toBeInTheDocument();
  expect(screen.getByText(new RegExp(`^${screeningProvider === 'openai' ? 'AI-assisted' : screeningProvider === 'local' ? 'Keyword-based' : 'Screening'} assessment based on`))).toBeInTheDocument();
  if (openaiFallback) expect(screen.getByRole('alert')).toHaveTextContent('OpenAI returned an invalid response');
  else expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('shows a placeholder when no candidate name is available', async () => {
  api.get.mockResolvedValue({ data: { screening: { name: '', fileName: 'resume 6.pdf', assessment: {} } } });
  render(<MemoryRouter initialEntries={['/results/2']}><Routes><Route path="/results/:screeningId" element={<ScreeningResult />} /></Routes></MemoryRouter>);
  expect(await screen.findByRole('heading', { name: 'Name unavailable' })).toBeInTheDocument();
});

test('explains why an unreliable assessment needs review', async () => {
  api.get.mockResolvedValue({ data: { screening: { name: 'Candidate', recommendation: 'Review needed', assessment: { requirements: [{ requirement: 'Kubernetes', fit: null }] } } } });
  render(<MemoryRouter initialEntries={['/results/2']}><Routes><Route path="/results/:screeningId" element={<ScreeningResult />} /></Routes></MemoryRouter>);
  expect(await screen.findByText(/A reliable requirement assessment is unavailable/)).toBeInTheDocument();
  expect(screen.getByText('Not assessed')).toBeInTheDocument();
});

test('requires a choice before linking a same-name candidate', async () => {
  api.get.mockResolvedValue({ data: { screening: { name: 'Jane Doe', assessment: {} } } });
  api.patch.mockRejectedValueOnce({ response: { data: { code: 'CANDIDATE_CONFIRMATION_REQUIRED', candidates: [
    { id: 8, name: 'Jane Doe', email: 'jane@example.com', current_title: 'Engineer' },
    { id: 9, name: 'Jane Doe', current_title: 'Analyst' },
  ] } } });
  api.patch.mockResolvedValueOnce({ data: { screening: { name: 'Jane Doe', assessment: {}, reviewDecision: 'shortlisted', candidateId: 9 } } });
  render(<MemoryRouter initialEntries={['/results/2']}><Routes><Route path="/results/:screeningId" element={<ScreeningResult />} /></Routes></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Add to Pipeline' }));
  const choice = await screen.findByRole('button', { name: /Jane Doe Analyst/ });
  expect(screen.getByRole('button', { name: 'Create new profile' })).toBeInTheDocument();
  fireEvent.click(choice);
  await waitFor(() => expect(api.patch).toHaveBeenLastCalledWith('/screen/screening/2/decision', { decision: 'shortlisted', candidateId: 9 }));
  expect(await screen.findByText('Shortlisted')).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});