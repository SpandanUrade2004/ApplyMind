// Skills and tools the honesty check recognises in a rewritten bullet (section 11.7), besides the synonym table.
// A term on this list that the profile does not back up gets the rewrite rejected.

/** Matched in any case. */
export const KNOWN_TERMS: string[] = [
  // Languages and web
  'Python', 'Java', 'Kotlin', 'C++', 'C#', 'Golang', 'PHP', 'Scala', 'Perl', 'MATLAB', 'Bash', 'Shell scripting', 'HTML', 'CSS', 'Sass',
  'Tailwind', 'Bootstrap', 'jQuery', 'Angular', 'Vue', 'Svelte', 'Redux', 'GraphQL', 'gRPC', 'WebSockets', 'Express.js', 'NestJS',
  'Django', 'Flask', 'FastAPI', 'Spring Boot', 'Ruby on Rails', 'Laravel', '.NET', 'Flutter', 'React Native', 'Streamlit', 'Gradio',
  // Data
  'MySQL', 'SQLite', 'NoSQL', 'Redis', 'Cassandra', 'DynamoDB', 'Firebase', 'Supabase', 'Elasticsearch', 'Neo4j', 'Snowflake', 'BigQuery',
  'Redshift', 'Databricks', 'dbt', 'Airflow', 'Kafka', 'RabbitMQ', 'Hadoop', 'PySpark', 'Apache Spark', 'ETL', 'Data warehousing',
  'Data pipelines', 'Data modeling', 'Pandas', 'NumPy', 'SciPy', 'Matplotlib', 'Seaborn', 'Plotly', 'Tableau', 'Looker', 'Metabase', 'Qlik',
  'SAS', 'SPSS', 'Google Sheets', 'Google Analytics', 'Mixpanel', 'VBA', 'DAX', 'Power Query',
  // ML and AI
  'Keras', 'JAX', 'XGBoost', 'LightGBM', 'CatBoost', 'OpenCV', 'YOLO', 'CNN', 'RNN', 'LSTM', 'BERT', 'GPT', 'Llama', 'Gemini', 'Claude',
  'ChatGPT', 'OpenAI', 'LangChain', 'LangGraph', 'LlamaIndex', 'CrewAI', 'AutoGen', 'FAISS', 'Pinecone', 'Chroma', 'ChromaDB', 'Weaviate',
  'Qdrant', 'Milvus', 'pgvector', 'Vector database', 'Vector databases', 'Embeddings', 'Fine-tuning', 'LoRA', 'RLHF', 'MLOps', 'MLflow',
  'Kubeflow', 'SageMaker', 'Vertex AI', 'Bedrock', 'Ollama', 'vLLM', 'ONNX', 'CUDA', 'AI agents', 'Agentic', 'Semantic search',
  'Recommendation systems', 'Time series', 'Forecasting', 'Reinforcement Learning', 'Transfer learning', 'Feature engineering',
  'Hypothesis testing', 'Regression', 'Clustering', 'NLTK', 'spaCy', 'Facial recognition', 'Object detection', 'OCR',
  // Cloud and engineering
  'Docker', 'Kubernetes', 'Terraform', 'Ansible', 'Jenkins', 'GitHub Actions', 'GitLab', 'Bitbucket', 'Linux', 'Nginx', 'Heroku', 'Vercel',
  'Netlify', 'Cloudflare', 'Lambda', 'EC2', 'S3', 'Serverless', 'Microservices', 'DevOps', 'Grafana', 'Prometheus', 'Datadog', 'Selenium',
  'Playwright', 'Cypress', 'Jest', 'Pytest', 'JUnit', 'Postman', 'Unit testing', 'System design', 'Distributed systems', 'OAuth',
  // Product, design and process
  'Agile', 'Scrum', 'Kanban', 'Jira', 'Confluence', 'Trello', 'Asana', 'Figma', 'Miro', 'Canva', 'Photoshop', 'Wireframing', 'Wireframes',
  'Prototyping', 'User research', 'User interviews', 'Usability testing', 'User stories', 'Market research', 'Competitive analysis',
  'Go-to-market', 'Product roadmap', 'Product roadmaps', 'Roadmapping', 'Product strategy', 'Stakeholder management', 'Project management',
  'SEO', 'CRM', 'Salesforce', 'HubSpot', 'Zapier', 'n8n', 'Growth hacking', 'Funnel analysis', 'Cohort analysis', 'RICE', 'PMP', 'Six Sigma',
];

/** Names that are also ordinary words or common abbreviations: counted only when written exactly like this. */
export const CASE_SENSITIVE_TERMS: string[] = [
  'R', 'C', 'Go', 'Rust', 'Ruby', 'Swift', 'Dart', 'Julia', 'Spring', 'Rails', 'Express', 'Spark', 'Hive', 'Beam', 'Ray', 'Dash', 'Unity',
  'Sketch', 'Notion', 'Slack', 'Linear', 'Segment', 'Amplitude', 'Chef', 'Puppet', 'Access',
];
/** Synonym-table wordings that are ordinary words in lower case ("excel at", "react to", "node", "rest"). */
export const CASE_SENSITIVE_SYNONYMS: ReadonlySet<string> = new Set([
  'REST', 'Excel', 'React', 'Node', 'Torch', 'Transformers', 'CV', 'PM', 'CI', 'DL', 'TF', 'TS', 'Prompting', 'Stats', 'Spreadsheets',
]);

/** Employers a model likes to name-drop at the start of a sentence, where a capital letter proves nothing. */
export const KNOWN_COMPANIES: string[] = [
  'Google', 'Microsoft', 'Amazon', 'Meta', 'Facebook', 'Apple', 'Netflix', 'Uber', 'Flipkart', 'Swiggy', 'Zomato', 'Razorpay', 'PhonePe',
  'Paytm', 'Infosys', 'Wipro', 'Accenture', 'Deloitte', 'IBM', 'Oracle', 'Adobe', 'Nvidia', 'TCS',
];
