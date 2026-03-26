from pathlib import Path
path=Path('src/App.test.jsx')
text=path.read_text()
prefix,suffix=text.rsplit('\n});\n',1)
new_tests="""
  it('renders the sidebar with Home selected and overview tiles visible', async () => {
    render(<App />);
    await screen.findByText(/System health/i);
    const homeButton = screen.getByRole('button', { name: /Home/i });
    expect(homeButton).toHaveClass('border-cyan-400');
    expect(screen.getByText('System health')).toBeInTheDocument();
    expect(screen.getByText(/Source directory/i)).toBeInTheDocument();
    expect(screen.getByText(/Freshest update/i)).toBeInTheDocument();
    expect(screen.getByText(/Alerts \+ Tasks/i)).toBeInTheDocument();
  });

  it('indicates the freshest update source and hides Control Panel approve buttons', async () => {
    render(<App />);
    await screen.findByText(/Freshest update/i);
    expect(screen.getByText(/Freshest update:/i)).toBeInTheDocument();
    const panel = screen.getByRole('heading', { name: /Control Panel/i }).closest('div');
    expect(within(panel).queryByRole('button', { name: /Approve/i })).toBeNull();
    expect(within(panel).queryByRole('button', { name: /Reject/i })).toBeNull();
  });

  it('ensures Codex renders before ChatGPT in the terminal preview', async () => {
    render(<App />);
    await screen.findByText(/Agent stream preview/i);
    const chatLabel = screen.getByText('ChatGPT', { selector: 'p' });
    const codexLabel = screen.getByText('Codex', { selector: 'p' });
    expect(codexLabel.compareDocumentPosition(chatLabel)).toBe(2);
  });
"""
path.write_text(prefix + '\n' + new_tests + '\n});\n' + suffix)
print('added new UI overview tests')
